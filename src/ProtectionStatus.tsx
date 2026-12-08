import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertIcon,
  AlertTitle,
} from './components/motion/alert';

export type ProtectionState = 'protected' | 'partial' | 'unprotected' | 'unknown';

const states = {
  protected: {
    variant: 'success',
    title: 'Full-size stop order found',
    description: 'Order coverage does not guarantee execution.',
  },
  partial: {
    variant: 'warning',
    title: 'Partial stop-loss coverage',
    description: 'Review the quantity covered by the stop order.',
  },
  unprotected: {
    variant: 'destructive',
    title: 'No stop-loss order found',
    description: 'Review the position and your exit plan.',
  },
  unknown: {
    variant: 'default',
    title: 'Coverage unknown',
    description: 'Order data is incomplete.',
  },
} as const;

/** Shared beUI protection card from the original position inspector. */
export function ProtectionStatus({ value, className = '' }: { value: ProtectionState; className?: string }) {
  const { variant, title, description } = states[value];
  return <Alert
    variant={variant}
    role="status"
    aria-label="Stop-loss coverage"
    className={`protection-status ${value} ${className}`}
    contentClassName="protection-status-content"
    style={value === 'unknown' ? { background: 'var(--surface-raised)', borderColor: 'var(--border)', color: 'var(--secondary)' } : undefined}
  >
    <AlertIcon className="protection-status-icon" />
    <AlertContent className="protection-status-copy">
      <AlertTitle className="protection-status-title">{title}</AlertTitle>
      <AlertDescription className="protection-status-description">{description}</AlertDescription>
    </AlertContent>
  </Alert>;
}

export default ProtectionStatus;
