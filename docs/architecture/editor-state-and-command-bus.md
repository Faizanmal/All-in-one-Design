# Editor state, commands and autosave

Canvas snapshots remain structured editable JSON. `EditorCommandBus` owns a bounded 50-step undo/redo history; each Fabric edit commits a reversible document snapshot, and loading a server, remote-collaboration or recovered draft state starts a fresh history baseline. Pointer movement emits transient snapshots for persistence while the final Fabric modification becomes one undo entry.

`EditorAutosaveController` is scoped by authenticated user ID and project ID. It stages snapshots in IndexedDB before network writes, throttles server saves so continuous dragging still flushes, and uses the project content revision for optimistic concurrency. A timeout, offline state or permission error keeps the local draft for recovery. Reopening a project offers the recovered snapshot and a discard action. A revision conflict retains the draft and asks the user to review server changes instead of overwriting them.

Project switches dispose the old queue and keep its draft under its own scope. In-flight saves always target their original project; late responses cannot update the newly selected project. Successful synchronization deletes that project's local draft. IndexedDB data is local to the browser origin and is not sent to analytics or shared between account IDs.

There is no schema or relational migration. Rollback is to revert the editor bus/autosave implementation. Existing server documents are unchanged; unsynchronized drafts remain in IndexedDB and can be recovered by the old client only by exporting or copying the JSON from browser storage before clearing site data.
