# Delete DM conversations

## What you'll see
- A **Delete conversation** action in the DM's existing three-dot menu and in the Messages list's press-and-hold/right-click menu.
- A confirmation dialog that states the selected deletion scope and that deletion cannot be undone.
- After success, the thread leaves Messages and the open chat returns to Messages. Ignite Support stays protected from deletion.

## Server and data handling
- Apply Paul's selected scope: delete only for the caller, or permanently for both participants.
- Restrict the operation to a current participant in that exact DM; never allow app admins or other accounts to delete it through this action.
- Remove the appropriate conversation, message and related records through the existing backend for each sign-in mode, with no Supabase fallback for secure sign-in.
- For encrypted DMs, remove server-side encrypted setup/message records and clear that conversation's on-device previews, pending sends and sealed history without touching other chats or the account's device identity.

## Verification
- Add focused tests for participant authorization, deletion scope, cleanup and prevention of deleted threads reappearing from caches.
- Run the relevant messaging and encrypted-chat suites, regenerate and check the canister interface bindings, and check the preview build.
- No live PROD data or deployed service will be changed by this implementation.
