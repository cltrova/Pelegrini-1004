import { cn } from '@/lib/utils';

export const transmissionSymbolSrc = '/brand/home/transmissao-transparent.png';
export const transmissionWordmarkSrc = '/brand/sidebar/transmissao-wordmark.png';

interface TransmissionFullLogoProps {
  className?: string;
  label?: string;
}

export function TransmissionFullLogo({ className, label = 'Casa da Transmissão' }: TransmissionFullLogoProps) {
  return (
    <span
      role="img"
      aria-label={label}
      data-transmission-full-logo=""
      className={cn('transmission-full-logo', className)}
    >
      <img className="transmission-logo-symbol" src={transmissionSymbolSrc} alt="" />
      <img className="transmission-logo-wordmark" src={transmissionWordmarkSrc} alt="" />
    </span>
  );
}
