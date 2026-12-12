export function Package({ name }: { name: string }) {
  const key = name.toUpperCase().replace(/[\s_-]/g, '')
  const passive = key.match(/^(0201|0402|0603|0805|1206)/)?.[0]
  const sot = key.match(/^SOT(23|89|223)/)?.[1]
  const flat = /[QD]FN|LQFP|QFP/.test(key),
    quad = /QFN|QFP/.test(key)
  const ball = key.includes('BGA')
  const connector = /FPC|CONN|HEADER|FFC|SOCKET|USB/.test(key)
  const small = /TSSOP|MSOP/.test(key)
  const count = small ? 7 : flat ? 6 : /SOIC|SOP/.test(key) ? 4 : 3
  const w = flat || ball ? 24 : small ? 26 : sot === '23' ? 21 : 32
  const h = flat || ball ? 24 : sot === '23' ? 12 : 16
  const pads = (n: number) =>
    Array.from({ length: n }, (_, i) => (
      <rect
        key={i}
        x={-w / 2 + ((i + 0.17) * w) / n}
        y={h / 2 - 2}
        width={(w / n) * 0.66}
        height={flat && !key.includes('QFP') ? 4 : 8}
        rx=".6"
      />
    ))
  return (
    <svg
      className="package"
      viewBox="-23 -18 46 36"
      aria-hidden="true"
      fill="#9baeb7"
      stroke="#486173"
      strokeWidth=".8"
    >
      {passive ? (
        <g
          transform={`scale(${{ '0201': 0.56, '0402': 0.68, '0603': 0.8, '0805': 0.94, '1206': 1 }[passive]})`}
        >
          <rect x="-19" y="-10" width="38" height="20" rx="2" />
          <rect x="-12" y="-10" width="24" height="20" fill="#25495a" />
          <path d="M-17-7h4m26 0h4" stroke="white" />
        </g>
      ) : connector ? (
        <>
          <rect x="-19" y="-10" width="38" height="20" fill="#d2dde0" rx="2" />
          <rect x="-16" y="-5" width="32" height="8" fill="#25495a" />
          <g fill="#ce9d45">{pads(8)}</g>
        </>
      ) : ball ? (
        <>
          <rect x="-15" y="-15" width="30" height="30" fill="#25495a" rx="2" />
          {Array.from({ length: 36 }, (_, i) => (
            <circle
              key={i}
              cx={(i % 6) * 4.6 - 11.5}
              cy={Math.floor(i / 6) * 4.6 - 11.5}
              r="1.6"
              fill="#d2dde0"
            />
          ))}
        </>
      ) : (
        <>
          {sot === '23' && !/SOT23[56]/.test(key) ? (
            <>
              <rect x="-2.5" y="-13" width="5" height="9" />
              <rect x="-10" y="5" width="5" height="8" />
              <rect x="5" y="5" width="5" height="8" />
            </>
          ) : sot === '89' || sot === '223' ? (
            <>
              <rect x="-9" y="-15" width="18" height="12" />
              {pads(3)}
            </>
          ) : (
            Array.from({ length: quad ? 4 : 2 }, (_, i) => (
              <g key={i} transform={`rotate(${i * (quad ? 90 : 180)})`}>
                {pads(count)}
              </g>
            ))
          )}
          <rect x={-w / 2} y={-h / 2} width={w} height={h} fill="#25495a" rx="1.8" />
          <path d={`M${2 - w / 2} ${2 - h / 2}h${w - 4}`} stroke="#668491" />
          <circle cx={4 - w / 2} cy={h / 2 - 3.6} r="1.4" fill="white" stroke="none" />
        </>
      )}
    </svg>
  )
}
