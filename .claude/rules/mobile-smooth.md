---
paths:
  - "ios/Taskdesk/Store.swift"
  - "ios/Taskdesk/TaskDetailView.swift"
  - "ios/Taskdesk/Markdown.swift"
  - "ios/Taskdesk/Dock.swift"
  - "ios/Taskdesk/VoiceOutbox.swift"
  - "ios/Taskdesk/TaskListView.swift"
  - "android/app/src/main/java/dev/taskdesk/mobile/ui/Markdown.kt"
---

Smooth scrolling and typing in the phone apps. The iPhone chat is a plain `VStack` (not lazy, see the comment in `TaskDetailView.body`), so every redraw of `TaskDetailView` reaches up to 60 messages. Rules that keep it smooth:

- A `@Published` value fires `objectWillChange` on every set, also with the same value, and every screen that observes the `Store` (the open chat too) redraws. The polls (`Store.refresh` every 4 s, the chat's `load` every 2.5 s, `VoiceOutbox.settle`) set a value only when it changed (`if error != nil { error = nil }`). `Store.listAt` is not `@Published`: it changes on every poll and what the views show from it changes only with `updating` or `offline`.
- Nothing that changes on every scroll frame goes into `@State` of the chat: the open card's place is kept as the Bool `cardInSight` (`onGeometryChange` gives a Bool), not its y.
- The chat's rows are `.equatable()` (`EventView`, `FoldedCard`, their `==` beside them): typing into the reply box, a poll or a card's change redraws only the rows that changed. Their closures are new on every redraw but act the same for the same message, so `==` compares only whether there is one. A new field that changes what a row shows goes into its `==`.
- `Markdown.blocks` and `Markdown.inline` cache by text (NSCache), so a redraw never parses a message again. Android does the same with `remember(text)` in `Markdown` (its chat is a `LazyColumn` and its `StateFlow`s skip equal values, so the rest does not apply there).
- `WorkWave` (the working dots) ticks 30 times a second, not every frame.
