// Silkscreen artwork and the two phosphor states of the test socket.
export function Mark() {
  return (
    <svg viewBox="0 0 42 42" aria-hidden="true">
      <g fill="currentColor">
        {[9, 16, 23, 30].map((x) => (
          <path key={x} d={`M${x} 1v40 M1 ${x}h40`} stroke="currentColor" strokeWidth="3.5" />
        ))}
        <rect x="5" y="5" width="32" height="32" rx="6" />
      </g>
      <path
        d="M15 13v7m12-7v7m-13 4v3h4v3h6v-3h4v-3"
        stroke="var(--paper)"
        strokeWidth="3.5"
        fill="none"
      />
    </svg>
  )
}

export function Chip({ pass }: { pass: boolean }) {
  return (
    <svg
      viewBox="0 0 52 41"
      className="sprite"
      fill="currentColor"
      aria-hidden="true"
      shapeRendering="crispEdges"
    >
      <path
        className="glint"
        d="M7 3h1v3h2v1H8v3H7V7H5V6h2zM46 26h1v2h2v1h-2v2h-1v-2h-2v-1h2zM3 31h2v2H3zM39 2h2v2h-2z"
      />
      <g className="silicon">
        <path d="M14 8h24v2h2v17h-2v2H14v-2h-2V10h2z" />
        {[16, 22, 28, 34].map((x) => (
          <path key={x} d={`M${x} 4h3v3h-3zM${x} 30h3v3h-3z`} />
        ))}
        <path d="M14 10h24v16H14z" fill="#122826" />
        <path d="M16 12h2v2h-2zM20 33h2v5h-6v-2h4zm10 0h2v3h4v2h-6z" />
        {pass ? (
          <>
            <path className="eyes" d="M19 15h3v5h-3zm11 0h3v5h-3z" />
            <path d="M22 21h2v2h4v-2h2v2h-2v2h-4v-2h-2zM12 19H9v2H7v2H5v4h5v-4h1v-2h1z" />
            <path
              className="wave"
              d="M40 19h3v-2h2v-3h-2v-4h2V8h1v3h1V7h1v4h1V9h1v6h-3v4h-2v2h-5z"
            />
            <path d="M3 13h2v2H3zm35 21h2v2h-2z" />
          </>
        ) : (
          <>
            {[18, 29].map((x) => (
              <path
                key={x}
                transform={`translate(${x} 15)`}
                d="M0 0h2v2h2V0h2v2H4v2h2v2H4V4H2v2H0V4h2V2H0z"
              />
            ))}
            <path d="M23 23h6v2h-6zM12 18H9v-2H7v-4H3v5h3v2h3v1h3zm28 0h3v-2h2v-4h4v5h-3v2h-3v1h-3z" />
          </>
        )}
      </g>
    </svg>
  )
}

export function PackageTop({ pkg }: { pkg: string }) {
  const small = (pkg.startsWith('T') && pkg !== 'TSSOP-8') || pkg === 'SOT-25'
  const leads = small ? 3 : 4
  return (
    <svg viewBox="-26 -23 52 46" aria-hidden="true">
      <g transform={small ? 'scale(.8 .78)' : pkg === 'TSSOP-8' ? 'scale(.83 1)' : ''}>
        {[1, -1].map((side) => (
          <g key={side} transform={`scale(1 ${side})`}>
            {Array.from({ length: leads }, (_, i) =>
              pkg === 'SOT-25' && side === -1 && i === 1 ? null : (
                <g key={i} transform={`translate(${(i - (leads - 1) / 2) * (small ? 13 : 10)} 0)`}>
                  <path d="M-3 10h6v10h-6z" fill="#aba89c" stroke="#111" />
                  <path d="M-2 14h4v2h-4zm0 4h4v1h-4z" fill="#fffdf0" />
                </g>
              ),
            )}
          </g>
        ))}
        <rect x="-21" y="-13" width="42" height="26" rx="2" fill="#111" stroke="#090909" />
        <path fill="#414244" d="M-20-12h40v21h-40z" />
        <path stroke="#747474" d="M-19-11h38" />
        <circle cx="-15" cy="5" r="2" fill="#17181a" />
        <path d="M-9-4h4m1 0h7m2 0h4M-9 0h3m2 0h5m2 0h4" stroke="#92938e" />
      </g>
    </svg>
  )
}

// Three inked package sketches on the preset tickets. Draw leads in local board coordinates.
export function Sketch({ kind }: { kind: string }) {
  const resistor = kind === 'resistor',
    amp = kind === 'current-sense'
  const pins = amp ? [9, 23, 37, 51] : [6, 28, 50]
  return (
    <svg
      viewBox="0 0 112 86"
      fill="var(--paper)"
      stroke="currentColor"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <g transform="translate(9 40) matrix(.98 -.43 .78 .52 0 0)">
        {!resistor && (
          <g fill="currentColor">
            {(amp ? pins : [28]).map((x) => (
              <path key={x} d={`M${x} 5v-13h8V5z`} />
            ))}
          </g>
        )}
        <path fill="currentColor" d="M0 0h64v37l-12 15h-64V15z" />
        <path d="M0 0h64v37H0z" />
        {resistor ? (
          <>
            <path fill="currentColor" d="M12 0h40v37H12z" />
            <path d="M0 37h12L0 52h-12zM52 37h12L52 52H40z" />
            <text
              x="32"
              y="24"
              fontSize="16"
              textAnchor="middle"
              fill="var(--paper)"
              stroke="none"
              fontFamily="var(--mono)"
              fontWeight="600"
            >
              103
            </text>
          </>
        ) : (
          <>
            <path fill="currentColor" d="M3 3h58v31H3z" />
            <circle cx="10" cy="26" r="3" stroke="none" />
            <path stroke="var(--paper)" d="M18 10h20m2 0h6M18 15h8m3 0h16M18 20h18" />
            {pins.map((x) => (
              <g key={x} transform={`translate(${x - 6} 44)`}>
                <path d="M0 0h8v6L0 16v5h-8v-6L0 5z" />
                <path d="M0 6h8m-16 10h8" />
              </g>
            ))}
          </>
        )}
        {Array.from({ length: 8 }, (_, i) => (
          <path key={i} stroke="var(--paper)" strokeWidth="1" d={`M-2 ${i * 4 + 4}l-8 10`} />
        ))}
      </g>
    </svg>
  )
}
