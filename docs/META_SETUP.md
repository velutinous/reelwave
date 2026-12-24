# Operator setup: Meta app for Instagram Login

Only the instance operator configures Meta. Creators never need keys or a clone of this repo. Verify every step against Meta's current pages, because Meta changes these screens often. Nothing here has been verified against a live app yet.

Reference pages (checked when this was written):
- Instagram API with Instagram Login: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/
- Business Login and Get started: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login
- Access token reference: https://developers.facebook.com/documentation/instagram-platform/reference/access_token/
- Create an Instagram app: https://developers.facebook.com/documentation/instagram-platform/create-an-instagram-app

## 1. Prepare the public URLs

Your instance must be served over HTTPS at a stable domain, for example `https://reelwave.example.com`.

| Purpose | Path on your instance |
| --- | --- |
| OAuth redirect (exact match required) | `https://reelwave.example.com/auth/instagram/callback` |
| Deauthorize callback (POST, signed_request) | `https://reelwave.example.com/webhooks/meta/deauthorize` |
| Data deletion request URL (POST, signed_request) | `https://reelwave.example.com/webhooks/meta/data-deletion` |
| Data deletion status page (shown to users) | `https://reelwave.example.com/account/deletion` |
| Privacy policy | Your own page. Add it at `/privacy` in your deployment or host it elsewhere. |
| Terms of service | Your own page. |

Set `BASE_URL=https://reelwave.example.com` so the redirect URI is built on the server.

## 2. Create the app

1. In the Meta developer dashboard, create an app and choose the Instagram (Instagram API with Instagram Login) use case.
2. Copy the **Instagram App ID** and **Instagram App Secret** into `META_APP_ID` and `META_APP_SECRET` on the server only. Never put them in the browser, a URL, a log, or the repository.
3. In **Business login settings**, add the OAuth redirect URI above, the deauthorize callback URL, and the data deletion request URL.
4. Set the app's privacy policy URL and terms of service URL, and the app icon.

## 3. Permissions (least privilege)

Reelwave requests, by default:

- `instagram_business_basic`: profile and media read access. Required for connection and refresh.
- `instagram_business_manage_insights`: insights for your own accounts. Named on the App Review step in Meta's documentation. Review what Meta currently requires for this permission before submitting.

Optional, off by default (`META_ENABLE_PUBLISHING=true` only after you implement and approve publishing):

- `instagram_business_content_publish`: publishing. Not used by this build, and nothing posts.

Do not request permissions you do not use. The code only asks for the scopes configured in `src/config.ts`.

## 4. Development and testers

1. While the app is in Development mode, add the Instagram accounts you test with as testers (roles in the app dashboard). Testers must accept the invitation in Instagram.
2. Test the full path: Connect Instagram, approve, land on Settings, disconnect, reconnect, deny at Meta (it must say nothing was connected), use a personal account (it must explain the limit), and send a deauthorize or data deletion request from Instagram's app settings.

## 5. App Review and Advanced Access

- External creators outside your testers need **App Review** for the permissions in use, with a screencast and written use-case notes. Use the reviewer walkthrough below.
- Standard access covers testers and app roles. Advanced Access is needed for public use of the permissions. Check the current Meta requirements for each permission before you submit.
- Do not describe the app as approved or live until Meta confirms it in your dashboard.

## 6. Going live for external creators

1. Complete App Review for the permissions in use.
2. Switch the app to Live mode in the dashboard once review passes.
3. Confirm with a real creator account (not a tester) before announcing access.
4. Keep the deauthorize and data deletion endpoints reachable. Meta uses them, and they must verify `signed_request` with the app secret. This build does that verification.

## 7. Reviewer walkthrough (for App Review)

1. Open the instance home page. Show "Connect Instagram".
2. Tap **Connect Instagram**. Meta's dialog shows only the listed permissions.
3. Approve. Reelwave shows the connected username on Settings.
4. Open **Today**. Explain that Reelwave reads only the connected account's profile and insights, and uses them to show the creator their own growth.
5. Open **Settings**, then **Disconnect**. The stored token is erased immediately.
6. Use **Export JSON** and **Delete my Reelwave data** to show user control.

## 8. Limits to disclose to creators

- Personal Instagram accounts cannot use this API. Reelwave says so, and offers CSV import.
- Instagram does not provide a trending-audio API. Reelwave does not claim any sound is cleared for every account.
- Reelwave never posts, follows, likes, comments or messages on a creator's behalf.
