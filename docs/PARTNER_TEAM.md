# Shop team (invitations)

The owner of a print shop (the account that registered it, `Partner.userId`) can invite up to
5 other people. Nobody is added until they accept. This follows how GitHub organisations and
Shopify staff accounts work: an emailed invitation that the person accepts, valid for 7 days.

## How it works
1. **Invite:** the owner enters an email in Settings → Team. We email a link
   (`/partner/invite/<token>`). The shop shows it under "Pending invitations".
2. **Accept:** the person signs in **with that email** (email code or Google, both prove they
   own it) and accepts, either:
   - from the link (website), or
   - in the Partner app: signing in with no shop shows the invitation before "Register your
     shop", or
   - on the website dashboard, which lists open invitations above "Become a partner".
3. **Joined:** the email is added to `Partner.team`. Their next sign-in opens the shop.

## Rules
- **The link alone grants nothing.** Accepting needs a signed-in account whose proven email is
  the invited one. The link page shows the shop and a masked email only.
- **Single use, hashed, 7 days.** Only the SHA-256 of the link token is stored. Resending
  replaces the link (the old one stops working) and starts a new 7 days. Expired invitations
  stay listed as "Expired" with a Resend button.
- **Places:** members plus open invitations count toward the 5.
- **One shop per account:** an email that owns a shop or is on another team can't be invited
  or accept. Accepting one invitation cancels that email's other open invitations.
- **Decline / cancel:** the invitee can decline; the owner can cancel an open invitation.
- **Owner only:** payout account, team, shop name. Members can do everything else (orders,
  messages, prices, devices, going online).
- **Removal is immediate:** membership is checked on every partner request and every token
  refresh, and the member's devices are signed out of the shop. A member can leave.
- **Deletion:** deleting a shop or an account cancels its open invitations.

## API

| Call | Who | Result |
|---|---|---|
| `GET /api/partner/team` | owner, member | `{ team: { owner, members:[{email,addedAt}], invites:[{email,invitedAt,expiresAt,expired}], limit, role } }` (invites: owner only) |
| `POST /api/partner/team { email }` | owner | emails an invitation: 201 `{ team }`, or 200 when resent |
| `DELETE /api/partner/team { email }` | owner; member for own email | removes a member or cancels an invitation → `{ team }` |
| `GET /api/partner/invites` | signed in (web session, partner app, onboarding token) | `{ invites:[{id, shopName, invitedBy, expiresAt}] }` |
| `GET /api/partner/invites/preview?token=` | anyone | `{ invite:{shopName, email (masked), invitedBy, expiresAt, status} }` |
| `POST /api/partner/invites/accept { id \| token }` | the invited email | app (onboarding token): `{ success, session }`; web: `{ success, session:null, partnerId }` |
| `POST /api/partner/invites/decline { id \| token }` | the invited email | `{ success:true }` |
| sign-in `403 not_a_partner` | partner app | now includes `invites` |
| `GET /api/partner/profile` | owner, member | includes `role: 'owner' \| 'member'` |
| `POST /api/partner/profile { businessName }` | owner | 2–80 chars; renames shop 1 too |

Errors are `{ success:false, code, error }`: 400 `invalid_email`, `team_full`, `invalid_name`,
`invalid_request`; 401; 403 `owner_only`, `wrong_email`, `email_not_verified`; 404 `not_member`,
`invite_not_found`; 409 `already_member`, `email_in_use`, `already_partner`; 410
`invite_expired`; 429.

Code: `src/lib/partnerTeam.ts`, `src/models/PartnerInvite.ts`, `src/lib/partnerInvites/caller.ts`,
`src/app/api/partner/invites/*`, `src/app/partner/invite/[token]/page.tsx`,
`src/components/partner/{PartnerTeamCard,PartnerInvitations}.tsx`. Tests:
`src/app/api/partner/team/__tests__/team.integration.test.ts`.

People added directly before invitations existed stay members.
