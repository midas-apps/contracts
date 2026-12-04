# N E M E S I S — Verified Findings: FullRedemptionVault

## Scope

- Branch `feat/full-redemption-vault` @ `a5d2fdf8`, Solidity 0.8.34
- `contracts/FullRedemptionVault.sol`, `contracts/interfaces/IFullRedemptionVault.sol`
- Dependencies traced: `ManageableVault` (tokensConfig, fee, tokensReceiver, waivers), `RedemptionVault._approveRequest` (parity), `DataFeed`, `mToken.burn` / `_beforeTokenTransfer`, `WithMidasAccessControl`, `MidasAuthLibrary`, `MidasAccessControl.getRoleTimelockDelay`, `MidasTimelockManager`, `PauseGuardsLibrary`, `Greenlistable`
- Requirements: ENG-2591 spec + Linear thread decisions
- Not in scope: deploy scripts, config importer, tests
- Entry points analysed: 37. Coupled state groups: 5. Passes: 4 (Feynman, State, targeted Feynman, targeted State — pass 4 produced no delta)
- Verification: code trace only. No finding reached Medium, so no PoC tests were written.

## Result

No Critical, High or Medium findings. 7 Low, 5 Informational, 5 spec items that need a product answer.

## Coupled state map

| Group | Invariant | Writers | Status |
|---|---|---|---|
| `held[token]` ↔ requests | `held[t] = Σ reserved(paymentToken=t) + Σ depositLeft(depositAsset=t) + Σ serviceFee(depositAsset=t)` | createRequest, _reserve, _claim, reallocate, _cancelRequest, _finalizeRequest | synced on every path |
| `remaining` ↔ `reserved` ↔ `depositLeft` | claim of x takes share x/remaining of both, rounded down; last claim takes all | _claim, _reserve | synced; rounding dust stays with the request and goes to the last claim or reallocation |
| `rate` ↔ `reserved` | `reserved >= calc(remaining [+ mToken deposit], rate)` | _reserve, _claim | synced; _reserve recomputes from scratch |
| `activeRequests[wallet]` ↔ status | count of non-final requests | createRequest, _finalizeRequest | synced (all three final transitions call _finalizeRequest) |
| `tokenAllowance` ↔ reserved | consumed on reserve increase, never restored | _reserve | one-way by design, see L-4 |

Liquidity isolation holds: `_claim` can pay only from `request.reserved`; `_process`/`_adjustRate` can take only `balance - held`; `withdrawToken` is limited to the same free amount; the RV has no path into the FRV balance.

Masking code: `freeLiquidity` clamps `balance < held` to 0. Reachable only through mToken `clawback`/`burnGoverned` on the FRV address or a non-standard payment token, not through FRV code.

## Low

### L-1 Default cancel refunds without blacklist / sanctions check
`cancelRequest(uint256)` (`FullRedemptionVault.sol:522`) sends deposit + service fee to `request.wallet` with no check. The override `cancelRequest(uint256,address)` (`:529`) runs `_validateRecipient`. `_process` refuses a wallet that became blacklisted or sanctioned, so the only way to close such a request is a cancel, and the instant path pays the flagged wallet.
Fix: run `_validateRecipient(request.wallet)` in the default path, so a flagged wallet forces the timelocked override. If paying the original wallet is intended, say so in NatSpec.

### L-2 Reserved liquidity can be released before the deadline through rate correction
Agreed rule: the deadline is the minimum period for which liquidity stays reserved, and a pause does not allow early reallocation. `_reserve` (`:1017`) frees liquidity on any downward rate change, and `withdrawToken` can then move it. `safeAdjustRate` frees up to `maxRateAdjustmentBps` instantly; `adjustRate` (2-day timelock) can free all but one token unit. The deposit stays, and is seized at the deadline.
This is inside the admin trust model and guarded by the timelock, but the contract does not enforce the reservation commitment. Document it or accept it explicitly.

### L-3 No exit for a processed request other than claim or deadline
After processing there is no cancel. For Case F (liquidated user) liquidity idles until the deadline (or L-2 is used). For Case I (compromised wallet) the deposit cannot be returned on-chain to a safe wallet: the only route is `reallocate` after the deadline to `tokensReceiver` and a manual refund. Also no user-side cancel or timeout exists for a `Submitted` request, so deposit + fee stay locked until an admin acts (same model as RV requests).
Decide whether a timelocked "cancel processed request to address" is needed for v1.

### L-4 Allowance leaks on rate corrections
A downward correction does not restore `tokenAllowance` (`:1018`, documented), an upward one consumes it again. Down then up on the same request consumes allowance twice for the same liquidity. Reallocated, unused liquidity also never returns to the allowance. Ops must top up; consider restoring allowance up to the amount the request consumed.

### L-5 Final claim depends on the service fee transfer
`_claim` pushes the service fee to `serviceFeeReceiver` in the last claim (`:1285`). If that transfer reverts (receiver blacklisted in the payment token, or not greenlisted for a permissioned mToken when the fee is in mToken), the final claim reverts. The user can still claim `remaining - 1 wei`, the request then closes only by reallocation. Same dependency in `reallocate` on `tokensReceiver`.
Operational: both receivers and the FRV itself must be able to hold the mToken when `isPermissioned` is set.

### L-6 Claim and refund recipients may be the vault itself
`_validateRecipient` (`:1434`) accepts `address(this)`. A claim with `recipient = FRV` turns the payout and deposit share into free liquidity; the same for `refundAddress` in the override cancel. User or operator error only. Reject `address(this)`.

### L-7 A wrong rate is claimable immediately
Processing makes the request claimable in the same block; pause and correction are reactive. A user who sees a downward correction or a pause in the mempool can claim first, up to the mTokens they hold. RV approval has the same property. Mitigation is operational (private submission of pause/correction); a short claim delay after processing would close it.

## Informational

- I-1 `request.paused` stays `true` when a paused request is reallocated (`:501`). Cosmetic; clear it in `reallocate`.
- I-2 `processAtCustomRate` (unbounded rate) has no timelock, the unbounded `adjustRate` has 2 days. Parity with RV `approveRequest`, but the asymmetry inside FRV is worth a conscious decision.
- I-3 "Safe" rate checks compare with `savedRate` only, never with the live feed. `safeProcessAtSavedRateBulk` has no staleness limit for an old request. Parity with RV.
- I-4 One wallet that fails greenlist/blacklist/sanctions reverts a whole bulk processing call. Parity with RV.
- I-5 Bounds are enforced at use, not in setters (documented). An out-of-bounds `depositPercentageBps`, `serviceFeeAmount`, `minRequestAmount` or `claimPeriod` stops `createRequest` / processing / `extendDeadline` until fixed.

## Spec conformance

Implemented as agreed (verified by trace): deposit in mToken or stable pToken; USD service fee converted at the creation rate, waivable, refunded on cancel, paid out only at final state; only mToken/USD rate saved at creation; peg check + exclusive reservation + allowance consumption at processing and at every rate change; atomic burn-and-pay claim with pro-rata deposit; requester-only claim with per-call recipient (blacklist + sanctions, no greenlist); no feed or RV read in claim; mToken deposit burned pro-rata and paid at request rate and fee, returned as mToken on cancel, sent un-burned on reallocation; token fee never transferred; reallocation only after deadline, to the RV `tokensReceiver`; cumulative correction bound from `processedRate`; unbounded timelocked correction; pause only after processing with network delays; deadline extension up to now + claim period; cancel override recipient; no venue data on-chain; RV code untouched.

Items that need a product answer:

1. **Deposit after the deadline.** Spec body, Cases D and E: after the deadline the deposit "is not returned automatically as part of a redemption". Thread decision (Sara, point 1): pro-rata return continues until `reallocate`. The code follows the thread. The spec text should be updated.
2. **Deposit refund recipient.** Sara's last question in the thread is unanswered. The code sends the deposit share to the per-claim `recipient`, not to the requester.
3. **Cases F and I after processing.** See L-3.
4. **Status names.** `ReadyToClaim` / `PartiallyClaimed` / `Reallocated` instead of `ReadyToRedeem` / `PartiallyRedeemed` / `Expired`; `Paused` is a flag, not a status.
5. **Override cancel delay.** The override refund always waits 2 days. The thread did not fix a delay.

## False positives eliminated

- Unpause executed before a pending correction by a third party: `executeTimelockOperation` is admin-only.
- Rounding extraction through many small claims: payout and deposit share round down, `reserved` stays > 0 until the last claim.
- Deposit of one request used as liquidity of another when deposit asset = payment token: `held` covers deposits and fees.
- Token fee parity: FRV uses `tokensConfig.fee` with the RV waiver, same as RV non-instant `_getFee`.
- Missing peg enforcement: `DataFeed.getDataInBase18` reverts outside `minExpectedAnswer`/`maxExpectedAnswer` and on staleness.
