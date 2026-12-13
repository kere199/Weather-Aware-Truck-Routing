import type { RiskLevel } from '../../api/types'
import { RISK_GLYPHS, RISK_LABELS } from '../../lib/risk'

export function RiskBadge({ level }: { level: RiskLevel }) {
  return (
    <span className={`badge badge--${level}`}>
      <span aria-hidden="true">{RISK_GLYPHS[level]}</span> {RISK_LABELS[level]}
    </span>
  )
}
