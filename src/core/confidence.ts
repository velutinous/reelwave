// Plain-language confidence labels shown next to every alert.
export function confidenceText(level: string): string {
  switch (level) {
    case 'high': return 'High confidence: three or more comparable readings, enough new uses, and a fresh latest reading.';
    case 'medium': return 'Medium confidence: two comparable intervals and a recent reading. Recheck before filming.';
    case 'low': return 'Low confidence: thin or old evidence. Treat this as a hint, not a signal.';
    default: return 'Not measured.';
  }
}
