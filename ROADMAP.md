# Roadmap

LiveMitschrift is usable in lectures today. The items below are planned. The
order is a rough priority, not a promise.

## Next

- **Signed and notarized macOS download.** This needs an Apple Developer ID; see
  [releasing](docs/releasing.md). Until then, build the app from source.
- **More languages.** The desktop app and the viewer are available in German
  and English. Further languages need only another catalogue per package.
- **Single sign-on for lecturers (OpenID Connect).**
  - Lecturers sign in on the server with their institutional account instead of
    receiving a personal key from an administrator.
  - Only usernames that an administrator has allowed may publish.
  - Students keep reading without an account.
- **Sign-in from the app.** A "Sign in" button opens the browser and the app
  receives a personal key automatically, similar to the OAuth device flow.
- **Viewer performance.** When many readers in Follow mode request the same page
  at once, the server should share one prepared page snapshot between them.

## Not planned

- Windows or Linux desktop releases. The code keeps portable modules separate,
  but only macOS is released. An experimental Windows build (#95) runs in CI
  for manual tests; it is unsigned and not part of releases.
- Concurrent writers or collaborative editing.
- Multiple backend workers or horizontal scaling.
- An automatic app updater.
