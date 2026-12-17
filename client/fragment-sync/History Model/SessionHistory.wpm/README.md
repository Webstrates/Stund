# SessionHistory

Connects Stund to a SessionHistoryServer (the history server) for session creation, joining, ingest and playback.

- `Session History API.jsx` (`.api`): loads the server's `session.js` client and manages access tokens and connections.
- `Session History.jsx` (`.default`): React hooks (`useSession`, `useSessionIngest`, `useSessionModel`, …). The live connection is kept in `window.sessionHistory`, and changes are announced with the `stund-history-local-change` window event.
- `Session Spec.jsx` (`.session-spec`): builds the session spec used when creating a session.
- `Peer Connection ICE Config.jsx` (`.ice-config`): adds the meeting's STUN/TURN servers to client-to-client streams (see below).

## Peer Connection ICE Config

Client-to-client streams (webstrates `signalStream`) build their `RTCPeerConnection`s from `webstrate.config.peerConnectionConfig`. On client-isolation networks, the public STUN servers announced by webstrates are not enough, and peers only reach each other through the meeting server's STUN/TURN.

Once `startICEServerSync()` has been called, the module keeps working for the lifetime of the page. `StreamManager` calls it on mount, and further calls do nothing. Whenever a history session is connected, the module asks the server for its **client-facing** ICE servers with `session.requestICEServers()`. These can be coturn short-lived credentials, a TURN API such as Cloudflare, or static entries, but never the server's own NAT-internal servers. The module then merges them into `peerConnectionConfig`:

- **Merge order:** entries announced by webstrates stay first, and the meeting's entries are added after them, deduplicated by `urls`. Entries this module applied earlier are tracked, so rotated credentials replace stale ones instead of piling up.
- **Sticky config:** webstrates only fills `peerConnectionConfig` while it is unset, so the merged value sticks and later announcements do not overwrite it.
- **No announcement:** some deployments deliberately announce nothing. After a 5 s grace period, the fetched list is merged onto an empty config.
- **Refresh:**
  - The refresh time comes from the expiry embedded in coturn short-lived usernames, clamped to 30 s–300 s.
  - After a failure, it retries after 65 s, just past the history client's 60 s refusal cache.
  - On window focus or when the tab becomes visible, it refreshes immediately, because background timers are throttled.
- **Without a session:** the last applied entries stay in place. Stale relay credentials are simply ignored by ICE, so streaming keeps working.

### API

```js
import { startICEServerSync, refreshICEServers, ICE_SERVERS_APPLIED_EVENT } from '#SessionHistory .ice-config';
```

- `startICEServerSync()` starts the refresh loop. Calling it again does nothing.
- `refreshICEServers()` fetches now and returns a promise. It resolves when a fetched list is applied, or as soon as it is clear none will be: no session, a legacy server, an empty list, a failed fetch, or a page where the config is not writable.
- `ICE_SERVERS_APPLIED_EVENT` (`'stund-ice-servers-applied'`) is a window event. It is dispatched the first time a list is applied, and whenever the merged list changes.

The module's state lives in `window.peerConnectionICEState`, so it survives the fragment being run again: applied keys, last fetched servers, the bound session, the timer and readiness waiters. The logic itself is only available through the imports above.

### Use in StreamManager

- `StreamManager` calls `startICEServerSync()` on mount.
- `useStreamSharing` calls `refreshICEServers()` before the permission prompt. Right before registering the stream, it waits for the promise for at most 2.5 s, so a slow or dead history server never blocks a share.
- `StreamManager` re-registers its `signalStream` listener on `ICE_SERVERS_APPLIED_EVENT`. Re-registering re-requests the streams, so pairs that could not connect with the defaults are rebuilt.

### Compatibility

- A history server without `requestICEServers` produces one console warning, and streams use the webstrates defaults.
- If `peerConnectionConfig` is not writable on the page, the module logs one console warning and does nothing.
