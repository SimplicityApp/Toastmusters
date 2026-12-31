# Principles

1. The card never changes before its threshold. Floor to whole seconds.
2. Shared logic lives in `packages/shared`. The apps stay thin.
3. Only `apps/zoom-app/src/utils/zoomSdk.js` touches the Zoom SDK.
4. A user-visible change updates its test in the same PR (see CLAUDE.md, four layers).
5. Release flags default off. Sign-in is never behind a flag.
6. Club data and personal information stay out of the repo.
7. Timing is wall-clock based and survives a reload.
8. Card-swap speed is a feature.
