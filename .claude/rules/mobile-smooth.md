---
paths:
  - "ios/Taskdesk/Store.swift"
  - "ios/Taskdesk/TaskDetailView.swift"
  - "ios/Taskdesk/ChatModel.swift"
  - "ios/Taskdesk/VoiceNote.swift"
  - "ios/Taskdesk/MediaViewer.swift"
  - "ios/Taskdesk/Markdown.swift"
  - "ios/Taskdesk/Dock.swift"
  - "ios/Taskdesk/VoiceOutbox.swift"
  - "ios/Taskdesk/TaskListView.swift"
  - "ios/Taskdesk/API.swift"
  - "server/mobile.ts"
  - "android/app/src/main/java/dev/taskdesk/mobile/ui/Markdown.kt"
---

Smooth scrolling and typing in the phone apps. The iPhone chat is a plain `VStack` (not lazy, see the comment in `TaskDetailView.body`), so every redraw of the chat (`TaskChat`) reaches every shown message (25 at first, 25 more per page). Rules that keep it smooth:

- A `@Published` value fires `objectWillChange` on every set, also with the same value, and every screen that observes the `Store` (the open chat too) redraws. The polls (`Store.refresh` every 4 s, the chat's `load` every 2.5 s, `VoiceOutbox.settle`) set a value only when it changed (`if error != nil { error = nil }`). `Store.listAt` is not `@Published`: it changes on every poll and what the views show from it changes only with `updating` or `offline`.
- The chat does not observe the `Store`. `TaskDetailView` observes it only to hand it to `TaskChat` (`.equatable()`: the same task and store, the closures do not count), which holds it unobserved. `ChatModel` (ChatModel.swift, `@StateObject`, made once per open task) watches the Store and publishes only when what the chat shows from it changes (`seen`: its task, me, offline, people, places, the browser, its Bot, the flash, a share into it). A new Store value the chat's body reads goes into `ChatStoreView`, else the chat does not update on it. Children in the chat do not observe the Store either (`MediaView`, `RefText`, `VoiceBubble` use `Store.live?.api`).
- `ChatModel` owns the events, the poll and `d` (`ChatDerived`): the rows, the dock, the card answers, picks, names, the quotable messages, the steps, worked out in one pass when the events, the outbox, the voice outbox, the answered cards or the people change. The body reads only `d`; a new value worked out from the events goes into `compute()`, never into a computed property of the view (each one walked the whole chat on every build).
- Nothing that changes on every scroll or keyboard frame goes into `@State` of the chat: the heights, the card's and the end's place and the paging live in `ChatLayout` (a plain class in `@State`), written by `onGeometryChange` (no GeometryReader around the screen: it built the chat on every height change). What the screen shows from them is a Bool in state that is written only when it flips (`cardInSight`).
- Auto-scroll (`autoScroll`, one handler for new rows, a new card, Working and the first load): only while the person is at the newest part (`ChatLayout.atNewest`); their own message always scrolls. The first load over a saved copy changes it in place (no fade, no animated scroll); earlier pages load only after the first load, when the person scrolls up to the oldest shown row.
- The composer's own observables (`AttachmentDraft`, `DictationJobs`, the voice and dictation) are observed only around `composerContent` (`Observing`, `VoiceObserving`); a voice message's play time is `VoicePlayer.progress` (`VoiceProgress`), observed only by the playing bubble's clock and bar. The chat's `OpenURLAction` is one object for the chat's life (`ChatModel.openURL`).
- Pictures: `MediaCache` keeps them in an NSCache (thread safe, bounded, freed under memory pressure), decoded and scaled down (ImageIO, at most 3072 px) off the main thread; the aspect of an image seen before stays known, so its place keeps its height while it loads again.
- The chat's rows are `.equatable()` (`EventView`, `FoldedCard`, their `==` beside them): typing into the reply box, a poll or a card's change redraws only the rows that changed. Their closures are new on every redraw but act the same for the same message, so `==` compares only whether there is one. A new field that changes what a row shows goes into its `==`.
- `Markdown.blocks` and `Markdown.inline` cache by text (NSCache), so a redraw never parses a message again. Android does the same with `remember(text)` in `Markdown` (its chat is a `LazyColumn` and its `StateFlow`s skip equal values, so the rest does not apply there).
- `WorkWave` (the working dots) ticks 30 times a second, not every frame.
- The reply box's text is a `DraftBox` (a class held in `@State`, not observed by the chat); only `DraftObserving` around `composerContent` observes it, so a keystroke redraws the reply box, not the chat. Nothing outside `composerContent` may read `draft` in the body.
- The chat's poll (`ChatModel.startPoll`: one loop: 2.5 s, then a load; a load still under way skips the turn; each load counts up `generation`, and an older load's answer that comes after a newer one's is dropped) sends its ETag (`API.events(_:etag:)`, `ChatModel.etag`); the events route (web `routes/tasks.ts` and the phone listener `mobile.ts`) answers through `jsonCached` (gzip, 304 when unchanged), so an unchanged chat is neither downloaded nor decoded. A local change to `events` the server does not have yet (Cancel of a queued reply) clears the etag (`ChatModel.hide`), so the next load brings the whole chat.
