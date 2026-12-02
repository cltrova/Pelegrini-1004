import type { CSSProperties } from 'react';
import { transmissionSymbolSrc, transmissionWordmarkSrc } from '@/components/pelegrini/TransmissionFullLogo';

type WordmarkBranch = 'chevrolet' | 'transmissao';

// Pixel boundaries in the original transparent logos. Adjacent pieces share a boundary.
const wordmarks = {
  chevrolet: {
    width: 1013,
    height: 302,
    rows: [
      { top: 0, bottom: 151, edges: [0, 247, 367, 470, 622, 760, 1013], order: 0 },
      { top: 151, bottom: 302, edges: [0, 163, 271, 371, 471, 575, 684, 777, 871, 1013], order: 6 },
    ],
  },
  transmissao: {
    width: 2172,
    height: 724,
    rows: [
      { top: 0, bottom: 201, edges: [0, 850], order: 1 },
      { top: 201, bottom: 724, edges: [0, 277, 458, 650, 850], order: 2 },
      { top: 0, bottom: 724, edges: [850, 1033, 1327, 1414, 1598, 1777, 1965, 2172], order: 6 },
    ],
  },
};

export function ModuleWordmarkReveal({ branch, image }: { branch: WordmarkBranch; image: string }) {
  const { width, height, rows } = wordmarks[branch];
  const pieces = rows.flatMap(({ top, bottom, edges, order }) => edges.slice(1).map((right, index) => {
    const left = edges[index];
    const inset = [top / height, (width - right) / width, (height - bottom) / height, left / width]
      .map((part) => `${part * 100}%`).join(' ');
    const position = order + index;

    return <span className="pelegrini-wordmark-piece" key={position} style={{ '--wordmark-inset': inset, '--wordmark-order': position } as CSSProperties} />;
  }));

  if (branch === 'transmissao') {
    return (
      <span className="pelegrini-modules-letter-layer transmission-full-logo" aria-hidden="true">
        <span className="transmission-logo-symbol" style={{ '--wordmark-image': `url("${transmissionSymbolSrc}")` } as CSSProperties}>
          <span className="pelegrini-wordmark-piece pelegrini-wordmark-emblem" />
        </span>
        <span className="transmission-logo-wordmark" style={{ '--wordmark-image': `url("${transmissionWordmarkSrc}")` } as CSSProperties}>{pieces}</span>
      </span>
    );
  }

  return (
    <span className="pelegrini-modules-letter-layer" aria-hidden="true" style={{ '--wordmark-image': `url("${image}")` } as CSSProperties}>
      {pieces}
    </span>
  );
}
