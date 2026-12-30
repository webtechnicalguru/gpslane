export async function notifyOwner(subject: string, text: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) {
    console.error('[notify] RESEND_API_KEY missing')
    return
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM ?? 'GPS Lane <info@gpslane.com>',
      to: process.env.NOTIFY_EMAIL ?? 'vijay0262@gmail.com',
      subject,
      text,
    }),
  }).catch((e) => {
    console.error('[notify] fetch failed', e)
    return null
  })
  if (!res) return
  if (!res.ok) console.error('[notify] resend error', res.status, await res.text())
}

export async function notifyOwnerOfOrder({ payload, order }: { payload: any; order: any }): Promise<void> {
  const itemLines: string[] = []
  for (const item of order.items ?? []) {
    const variantId = typeof item.variant === 'object' ? item.variant?.id : item.variant
    let supplierText = 'supplier mapping not found'
    if (variantId) {
      try {
        const found = await payload.find({
          collection: 'supplier-products',
          where: { variant: { equals: variantId } },
          limit: 1,
          depth: 2,
          overrideAccess: true,
        })
        const mapping: any = found.docs[0]
        if (mapping) {
          const supplier = typeof mapping.supplier === 'object' ? mapping.supplier : null
          supplierText = [
            supplier?.code ?? supplier?.name ?? 'supplier',
            mapping.supplierProductId ? `pid ${mapping.supplierProductId}` : null,
            mapping.supplierVariantId ? `vid ${mapping.supplierVariantId}` : null,
            mapping.supplierSku ? `sku ${mapping.supplierSku}` : null,
          ].filter(Boolean).join(' · ')
        }
      } catch {
        supplierText = 'supplier lookup failed'
      }
    }
    itemLines.push(`- ${item.name} x${item.quantity ?? 1} — variant ${variantId ?? 'n/a'} — ${supplierText}`)
  }

  const a = order.shippingAddress ?? {}
  const address = [a.line1, a.line2, a.city, a.state, a.postalCode, a.country].filter(Boolean).join(', ')
  const text = [
    `Order: ${order.orderNumber}`,
    `Status: paid`,
    `Total: $${((order.totalCents ?? 0) / 100).toFixed(2)} ${String(order.currency ?? 'usd').toUpperCase()}`,
    `Customer: ${order.customerName} <${order.customerEmail}>${order.customerPhone ? ` · ${order.customerPhone}` : ''}`,
    `Ship to: ${address}`,
    '',
    'Items / supplier ordering IDs:',
    ...itemLines,
    '',
    'Manual CJ fulfillment: use the pid/vid values above in the shared CJ account.',
  ].join('\n')
  await notifyOwner(`New paid GPS Lane order ${order.orderNumber}`, text)
}
