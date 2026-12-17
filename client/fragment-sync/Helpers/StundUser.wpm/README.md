# Stund User

Provides the identity of the current user within Stund. Use it instead of reading `webstrate.user` directly whenever a user ID or display name is needed (history entities, chat authors, stream names, canvas cursors).


## Resolution

User IDs follow the Webstrates `name:provider` format:

- **Custom name** set by the user: `<slug>:stund` with the custom name as display name
- **Logged-in Webstrates user** without a custom name: `webstrate.user.userId` and `webstrate.user.displayName`
- **Anonymous user** without a custom name: a generated guest identity with a random four-digit number, e.g. `guest-4821:stund` with display name `Guest 4821`

The custom name and guest ID are stored in the `stund-user` Webstrate cookie (`webstrate.user.cookies.anywhere` when logged in, a browser cookie otherwise). The name can be edited in the Activity Session dialog.


## Import

```js
import { getStundUser, useStundUser, setStundUserName, stundUserReady, STUND_USER_CHANGED_EVENT } from '#StundUser .stund-user';
```


## API

- `getStundUser()`: returns `{ userId, displayName, isCustom, isGuest, webstrateUserId }` synchronously; before the cookie has loaded, it returns the Webstrates user or a temporary guest
- `stundUserReady`: promise that resolves once the stored user has loaded
- `setStundUserName(name)`: sets a custom name; an empty name resets to the default
- `useStundUser()`: React hook returning `[user, setStundUserName]`
- `STUND_USER_CHANGED_EVENT` (`stund-user-changed`): global event (see `subscribeGlobalEvent` in `#CoreHelpers .global-events`) triggered with the new user as payload whenever the user changes


## Usage

```jsx
function UserLabel() {
    const [user] = useStundUser();
    return <span title={user.userId}>{user.displayName}</span>;
}
```
