/**
 * 首屏视觉：一条金色发光路径穿过若干节点，终点是金色定位点；
 * 侧下方一个紫色发光盒子代表惊喜模式。
 *
 * ★ 用内联 SVG 而不是图片：这张图要跟着主题色走、要能动、要在任何分辨率下都清晰，
 *   而且它表达的是产品结构（路径=定制，盒子=惊喜），不是一张风景照。
 *
 * 动效克制：路径缓慢流光、定位点呼吸、盒子脉冲。三条都在 globals.css 里，
 * 且统一受 prefers-reduced-motion 收束。
 */
export function HeroVisual() {
  // 路径与节点共用同一组锚点 —— 节点必须真的落在线上，不能各写各的坐标
  const NODES = [
    { x: 150, y: 510 },
    { x: 130, y: 400 },
    { x: 230, y: 320 },
    { x: 250, y: 215 },
  ];
  const PATH = [
    "M 60 600",
    "C 110 560 150 555 150 510",
    "C 150 465 118 445 130 400",
    "C 142 355 215 365 230 320",
    "C 245 275 232 250 250 215",
    "C 268 180 320 175 348 138",
  ].join(" ");

  return (
    <svg className="hv" viewBox="0 0 560 640" role="img"
      aria-label="一条金色路径穿过几个节点通向定位点，旁边是一个紫色的惊喜盒子">
      <defs>
        <linearGradient id="hv-gold" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0%" stopColor="#8a6a24" />
          <stop offset="55%" stopColor="#d9a441" />
          <stop offset="100%" stopColor="#f7d489" />
        </linearGradient>
        <radialGradient id="hv-gold-glow">
          <stop offset="0%" stopColor="#f0c368" stopOpacity="0.42" />
          <stop offset="100%" stopColor="#f0c368" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="hv-violet-glow">
          <stop offset="0%" stopColor="#a78bfa" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#a78bfa" stopOpacity="0" />
        </radialGradient>
        <filter id="hv-soft" x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="7" />
        </filter>
      </defs>

      {/* 两团底光：金色收束在定位点，紫色收束在盒子 */}
      <circle cx="348" cy="96" r="150" fill="url(#hv-gold-glow)" />
      <circle className="hv-box-glow" cx="452" cy="516" r="140" fill="url(#hv-violet-glow)" />

      {/* 路径本体：底下一层模糊做辉光，上面一层实线 */}
      <path d={PATH} fill="none" stroke="url(#hv-gold)" strokeWidth="10"
        strokeLinecap="round" opacity="0.35" filter="url(#hv-soft)" />
      <path d={PATH} fill="none" stroke="url(#hv-gold)" strokeWidth="2.5" strokeLinecap="round" />
      {/* 流光：一小段亮线沿路径循环，靠 stroke-dashoffset 推 */}
      <path className="hv-flow" d={PATH} fill="none" stroke="#fbe3ab"
        strokeWidth="3" strokeLinecap="round" />

      {NODES.map((n, i) => (
        <g key={i}>
          <circle cx={n.x} cy={n.y} r="9" fill="#0b0a0f" stroke="#d9a441" strokeWidth="1.6" />
          <circle cx={n.x} cy={n.y} r="3" fill="#f0c368" />
        </g>
      ))}

      {/* 终点定位点 —— 尖端正好落在路径末端 (348,138) */}
      <g className="hv-pin">
        <path d="M348 44a30 30 0 0 1 30 30c0 20-30 64-30 64s-30-44-30-64a30 30 0 0 1 30-30z"
          fill="url(#hv-gold)" />
        <circle cx="348" cy="74" r="11" fill="#0b0a0f" />
      </g>

      {/* 惊喜盒子：盖子微微掀开一角，透出紫光 */}
      <g className="hv-box">
        <rect x="386" y="486" width="132" height="104" rx="14"
          fill="#150f26" stroke="#8b5cf6" strokeWidth="2" />
        <path d="M452 486v104" stroke="#8b5cf6" strokeWidth="2" opacity="0.55" />
        <rect x="374" y="452" width="156" height="32" rx="11"
          fill="#1d1436" stroke="#a78bfa" strokeWidth="2"
          transform="rotate(-6 452 468)" />
        {/* 掀开处漏出来的光 */}
        <path d="M392 470h120" stroke="#c4b5fd" strokeWidth="3" strokeLinecap="round"
          opacity="0.75" transform="rotate(-6 452 468)" />
        <g className="hv-sparks" fill="#c4b5fd">
          <path d="M404 424l3 8 8 3-8 3-3 8-3-8-8-3 8-3z" />
          <path d="M496 408l2.4 6.4 6.4 2.4-6.4 2.4-2.4 6.4-2.4-6.4-6.4-2.4 6.4-2.4z" opacity="0.7" />
        </g>
      </g>
    </svg>
  );
}
