# Shop team (extra sign-in emails)

The owner of a print shop (the account that registered it, `Partner.userId`) can add up to
5 other emails to the shop. Anyone who signs in with one of those emails, in the Partner
app or on the website, works for that shop.

- **Proof of email:** the email code and Google sign-in both prove the person owns the
  address. Password accounts with an unverified email get no access.
- **One shop per account:** an email that owns a shop or is on another shop's team can't be
  added.
- **Owner only:** payout account, team, shop name. Members can do everything else
  (orders, messages, prices, devices, going online).
- **Removal is immediate:** membership is checked on every partner request and every token
  refresh, and the member's devices are signed out of the shop.
- **Leaving:** a member can remove their own email.
- **Invite:** the added email gets a short "you were added to <shop>" message.

## API

| Call | Who | Result |
|---|---|---|
| `GET /api/partner/team` | owner, member | `{ team: { owner:{email,name}, members:[{email,addedAt}], limit, role } }` |
| `POST /api/partner/team { email }` | owner | 201 `{ team }` |
| `DELETE /api/partner/team { email }` | owner; member for own email | `{ team }` |
| `GET /api/partner/profile` | owner, member | now also returns `role: 'owner' \| 'member'` |
| `POST /api/partner/profile { businessName }` | owner | 2–80 chars; renames shop 1 too |

Errors are `{ success:false, code, error }`: 400 `invalid_email`, `team_full`, `invalid_name`;
403 `owner_only`; 404 `not_member`; 409 `already_member`, `email_in_use`; 429.

Code: `src/lib/partnerTeam.ts`, `src/lib/authz.ts` (`resolvePartnerRequest` returns `role`),
`src/lib/partnerAuth/service.ts` (`activePartner` checks the team), tests in
`src/app/api/partner/team/__tests__/`.
