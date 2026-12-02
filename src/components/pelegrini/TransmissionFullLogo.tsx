import { cn } from '@/lib/utils';

export const transmissionFullLogoSrc = '/brand/home/transmissao-full-white.png';

interface TransmissionFullLogoProps {
  className?: string;
  label?: string;
}

export function TransmissionFullLogo({ className, label = 'Casa da Transmissão' }: TransmissionFullLogoProps) {
  return (
    <img
      src={transmissionFullLogoSrc}
      alt={label}
      data-transmission-full-logo=""
      className={cn('transmission-full-logo', className)}
    />
  );
}
