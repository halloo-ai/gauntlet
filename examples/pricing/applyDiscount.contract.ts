import { changes, contract, fc, forbid, invariant } from "gauntlet-verify"
import { applyDiscount, InvalidCouponError } from "./pricing.js"

export default contract(applyDiscount, {
  intent: "Apply a percentage discount; cap total discount at 50%",
  inputs: () => [
    fc.record({
      subtotal: fc.double({ min: 0, max: 100_000, noNaN: true }),
      discountPct: fc.double({ min: 0, max: 150, noNaN: true }),
    }),
  ],
  examples: [
    [{ subtotal: 0, discountPct: 0 }],
    [{ subtotal: 100, discountPct: 0 }],
    [{ subtotal: 100, discountPct: 25 }],
    [{ subtotal: 100, discountPct: 50 }],
    [{ subtotal: 100, discountPct: 80 }],
  ],
  invariants: [
    invariant("never negative", (r) => r.total >= 0),
    invariant("never above original", (r, [cart]) => r.total <= cart.subtotal + 1e-6),
    invariant("cap holds at 50%", (r, [cart]) => r.total >= cart.subtotal * 0.5 - 1e-6),
    invariant("appliedPct capped in [0, 50]", (r) => r.appliedPct >= 0 && r.appliedPct <= 50),
    invariant("rejects negative or non-finite inputs with InvalidCouponError", () => {
      const badCases = [
        { subtotal: 100, discountPct: -10 },
        { subtotal: -1, discountPct: 10 },
        { subtotal: Number.NaN, discountPct: 10 },
        { subtotal: 100, discountPct: Number.NaN },
      ]
      for (const bad of badCases) {
        let caught: unknown = null
        try {
          applyDiscount(bad)
        } catch (err) {
          caught = err
        }
        if (!(caught instanceof InvalidCouponError)) return false
      }
      return true
    }),
  ],
  forbid: [
    forbid.throws(),
    forbid.mutatesInput(),
  ],
  changes: [
    changes.only("total", "when discountPct > 50"),
  ],
})
