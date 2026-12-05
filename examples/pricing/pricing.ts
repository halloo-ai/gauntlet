export class InvalidCouponError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "InvalidCouponError"
  }
}

export interface CartInput {
  subtotal: number
  discountPct: number
}

export interface DiscountResult {
  total: number
  appliedPct: number
}

/**
 * Applies a percentage discount to a cart subtotal, capping effective discount at 50%.
 */
export function applyDiscount(cart: CartInput): DiscountResult {
  if (!Number.isFinite(cart.subtotal) || cart.subtotal < 0) {
    throw new InvalidCouponError("Subtotal must be a non-negative finite number")
  }
  if (!Number.isFinite(cart.discountPct) || cart.discountPct < 0) {
    throw new InvalidCouponError("Discount percentage cannot be negative")
  }
  const appliedPct = Math.min(50, cart.discountPct)
  const total = Number((cart.subtotal * (1 - appliedPct / 100)).toFixed(6))
  return { total, appliedPct }
}
