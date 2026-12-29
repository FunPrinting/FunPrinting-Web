# Customer app sign-in

Moved to **[docs/APP_SIGNIN.md](APP_SIGNIN.md)**. It covers the customer app, the partner app
and the customer desktop app: email code, native Google, the browser Google fallback, the
desktop website session, the PKCE sign-in through `/customer/app-auth`, tokens, refresh,
sign-out and configuration.

Short version for the customer app: sign in with `POST /api/mobile/auth/verify-otp`,
`POST /api/mobile/auth/google/native` or `GET /api/mobile/auth/google/start` +
`POST /api/mobile/auth/google/exchange` (`app: 'customer'`). You get the same
`customer_access` token and rotating refresh token as before. Refresh and sign-out are still
`POST /api/customer/device-auth/refresh` and `POST /api/customer/device-auth/logout`.
