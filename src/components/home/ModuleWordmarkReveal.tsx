import type { CSSProperties } from 'react';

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
    width: 312,
    height: 104,
    rows: [
      { top: 0, bottom: 104, edges: [0, 94], order: 0 },
      { top: 0, bottom: 43, edges: [94, 157], order: 1 },
      { top: 43, bottom: 104, edges: [94, 114, 134, 157], order: 2 },
      { top: 0, bottom: 104, edges: [157, 173, 193, 206, 221, 230, 249, 269, 287, 312], order: 5 },
    ],
  },
};

export function ModuleWordmarkReveal({ branch, image }: { branch: WordmarkBranch; image: string }) {
  const { width, height, rows } = wordmarks[branch];

  return (
    <span className="pelegrini-modules-letter-layer" aria-hidden="true" style={{ '--wordmark-image': `url("${image}")` } as CSSProperties}>
      {rows.flatMap(({ top, bottom, edges, order }) => edges.slice(1).map((right, index) => {
        const left = edges[index];
        const inset = [top / height, (width - right) / width, (height - bottom) / height, left / width]
          .map((part) => `${part * 100}%`).join(' ');
        const position = order + index;

        return <span key={position} style={{ '--wordmark-inset': inset, '--wordmark-order': position } as CSSProperties} />;
      }))}
    </span>
  );
}
