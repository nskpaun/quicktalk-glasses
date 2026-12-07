"use client";

import type { ReactNode } from "react";

export type Partner = "Sally" | "Interviewer";

function Room() {
  return (
    <g>
      <rect width="1600" height="1000" fill="url(#wall-home)" />
      {/* window with afternoon light */}
      <rect x="90" y="120" width="400" height="430" rx="6" fill="#f3ead6" />
      <rect x="108" y="138" width="364" height="394" fill="url(#sky)" />
      <path d="M108 430 q90 -70 180 -20 t184 -30 v152 h-364z" fill="#8fae86" opacity="0.8" />
      <rect x="284" y="138" width="12" height="394" fill="#f3ead6" />
      <rect x="108" y="328" width="364" height="12" fill="#f3ead6" />
      <path d="M60 100 h110 q-30 240 20 480 h-130z" fill="#c9a98f" />
      <path d="M520 100 h-110 q30 240 -20 480 h130z" fill="#c9a98f" />
      <rect x="50" y="92" width="480" height="16" rx="8" fill="#7a6250" />
      {/* picture frames */}
      <rect x="1120" y="170" width="190" height="240" rx="4" fill="#6f5a49" />
      <rect x="1136" y="186" width="158" height="208" fill="#e9dcc6" />
      <circle cx="1215" cy="270" r="44" fill="#d9a05b" />
      <path d="M1136 394 l60 -80 50 50 48 -70 v100z" fill="#7d9a8c" />
      <rect x="1350" y="220" width="130" height="150" rx="4" fill="#6f5a49" />
      <rect x="1362" y="232" width="106" height="126" fill="#d7c7b2" />
      {/* floor, sideboard, lamp, plant */}
      <rect y="770" width="1600" height="230" fill="url(#floor-home)" />
      <rect y="762" width="1600" height="14" fill="#efe4d2" />
      <rect x="1060" y="560" width="470" height="220" rx="8" fill="#7b5c44" />
      <rect x="1080" y="582" width="205" height="176" rx="4" fill="#8a6950" />
      <rect x="1305" y="582" width="205" height="176" rx="4" fill="#8a6950" />
      <circle cx="1440" cy="430" r="170" fill="url(#lamp-glow)" />
      <rect x="1432" y="470" width="16" height="92" fill="#4f4038" />
      <path d="M1380 380 h120 l28 100 h-176z" fill="#f4dfb2" />
      <rect x="1150" y="490" width="70" height="72" rx="8" fill="#b6674a" />
      <path d="M1185 492 q-70 -80 -50 -170 q40 60 50 170 q-10 -120 30 -200 q30 90 -30 200 q30 -90 100 -120 q-20 90 -100 120z" fill="#5f8a5d" />
    </g>
  );
}

function Office() {
  return (
    <g>
      <rect width="1600" height="1000" fill="url(#wall-office)" />
      {/* window with blinds */}
      <rect x="80" y="110" width="430" height="470" rx="4" fill="#e9eef0" />
      <rect x="98" y="128" width="394" height="434" fill="url(#sky-office)" />
      {Array.from({ length: 14 }, (_, i) => (
        <rect key={i} x="98" y={136 + i * 31} width="394" height="15" fill="#f4f6f7" opacity="0.82" />
      ))}
      {/* whiteboard with a chart */}
      <rect x="1090" y="150" width="420" height="290" rx="6" fill="#8d979d" />
      <rect x="1104" y="164" width="392" height="262" fill="#f3f5f6" />
      <path d="M1140 380 l70 -60 60 30 80 -110 70 40" fill="none" stroke="#3f6f8f" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="1140" y="200" width="150" height="12" rx="6" fill="#aab4ba" />
      <rect x="1140" y="226" width="96" height="12" rx="6" fill="#c3cbd0" />
      {/* shelf */}
      <rect x="1120" y="520" width="380" height="16" fill="#6b5a4c" />
      <rect x="1150" y="440" width="34" height="80" fill="#38556b" />
      <rect x="1188" y="452" width="28" height="68" fill="#9b5b45" />
      <rect x="1220" y="446" width="40" height="74" fill="#6f7f58" />
      <rect x="1400" y="462" width="56" height="58" rx="6" fill="#d8dde0" />
      <path d="M1428 462 q-34 -50 -18 -90 q22 36 18 90 q0 -60 30 -84 q8 50 -30 84z" fill="#5f8a5d" />
      <rect y="800" width="1600" height="200" fill="#7f8a90" />
    </g>
  );
}

function Desk() {
  return (
    <g>
      <rect y="842" width="1600" height="158" fill="url(#desk)" />
      <rect y="836" width="1600" height="12" fill="#8a6c55" />
      <rect x="1010" y="866" width="250" height="18" rx="4" fill="#f1f1ee" transform="rotate(-3 1135 875)" />
      <rect x="230" y="852" width="92" height="96" rx="10" fill="#e6e9ea" />
      <path d="M322 876 q46 4 40 36 q-6 24 -40 22" fill="none" stroke="#e6e9ea" strokeWidth="12" />
    </g>
  );
}

/** Head-and-shoulders figure, drawn about a metre away and slightly left of centre. */
function Person({ who, talking }: { who: Partner; talking: boolean }) {
  const sally = who === "Sally";
  const skin = sally ? "#edc0a2" : "#c99673";
  const shade = sally ? "#dba888" : "#b37f5d";
  const hair = sally ? "#84402f" : "#2a2320";
  const top = sally ? "#2f7f86" : "#26354a";
  return (
    <g transform="translate(610 -70) scale(0.94)">
    <g className={`person${talking ? " person-talking" : ""}`}>
      {/* hair behind the head */}
      {sally && <path d="M-150 420 q-10 -210 150 -214 q160 4 150 214 q4 150 -34 262 h-232 q-38 -112 -34 -262z" fill={hair} />}
      {/* shoulders and top */}
      <path d="M-330 1200 v-200 q-6 -200 150 -246 l96 -34 h168 l96 34 q156 46 150 246 v200z" fill={top} />
      {sally ? (
        <path d="M-86 722 q86 76 172 0 l-22 -20 h-128z" fill="#f3ead6" />
      ) : (
        <>
          <path d="M-84 720 l84 110 84 -110 -30 -18 h-108z" fill="#f4f5f5" />
          <path d="M-14 742 h28 l14 190 -28 34 -28 -34z" fill="#8b3d3a" />
          <path d="M-180 754 l96 -34 84 250 h-90z" fill="#1d2a3c" opacity="0.5" />
          <path d="M180 754 l-96 -34 -84 250 h90z" fill="#1d2a3c" opacity="0.5" />
        </>
      )}
      {/* neck and head */}
      <path d="M-58 610 h116 v96 q-58 58 -116 0z" fill={shade} />
      <ellipse cx="0" cy="452" rx="128" ry="158" fill={skin} />
      <ellipse cx="-128" cy="466" rx="16" ry="30" fill={shade} />
      <ellipse cx="128" cy="466" rx="16" ry="30" fill={shade} />
      {/* hair in front */}
      {sally ? (
        <path d="M-136 440 q-20 -196 136 -200 q156 4 136 200 q-30 -110 -110 -134 q-90 60 -162 134z" fill={hair} />
      ) : (
        <path d="M-132 420 q-16 -150 132 -154 q148 4 132 154 q-18 -70 -52 -92 q-80 30 -160 0 q-34 22 -52 92z" fill={hair} />
      )}
      {/* face */}
      <g className="eyes">
        <ellipse cx="-50" cy="452" rx="13" ry="15" fill="#2b2420" />
        <ellipse cx="50" cy="452" rx="13" ry="15" fill="#2b2420" />
        <circle cx="-46" cy="447" r="4" fill="#fff" opacity="0.8" />
        <circle cx="54" cy="447" r="4" fill="#fff" opacity="0.8" />
      </g>
      <path d="M-78 416 q28 -16 56 -4" fill="none" stroke={hair} strokeWidth="8" strokeLinecap="round" />
      <path d="M78 416 q-28 -16 -56 -4" fill="none" stroke={hair} strokeWidth="8" strokeLinecap="round" />
      <path d="M-6 470 q-12 36 6 44 q14 4 20 -4" fill="none" stroke={shade} strokeWidth="7" strokeLinecap="round" />
      <ellipse cx="-84" cy="514" rx="26" ry="16" fill="#e58f7c" opacity={sally ? 0.35 : 0.18} />
      <ellipse cx="84" cy="514" rx="26" ry="16" fill="#e58f7c" opacity={sally ? 0.35 : 0.18} />
      {/* mouth: a smile at rest, opening and closing while talking */}
      <path className="mouth-rest" d="M-44 548 q44 36 88 0" fill="none" stroke="#8c3f3a" strokeWidth="9" strokeLinecap="round" />
      <ellipse className="mouth-open" cx="0" cy="556" rx="34" ry="20" fill="#7a2f2f" />
    </g>
    </g>
  );
}

/**
 * What the wearer sees: the room and the person in front of them, through the frame of the
 * glasses, with the display floating in the right lens. `children` is the display.
 */
export function GlassesView({
  partner,
  present,
  talking,
  children,
}: {
  partner: Partner;
  present: boolean;
  talking: boolean;
  children: ReactNode;
}) {
  const office = partner === "Interviewer";
  return (
    <div className="view">
      <svg className="view-world" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="wall-home" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#d9cbb8" />
            <stop offset="1" stopColor="#c2b19c" />
          </linearGradient>
          <linearGradient id="wall-office" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#c5ced3" />
            <stop offset="1" stopColor="#a9b5bb" />
          </linearGradient>
          <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#a9d3ea" />
            <stop offset="1" stopColor="#f6e7c4" />
          </linearGradient>
          <linearGradient id="sky-office" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#9fc4dc" />
            <stop offset="1" stopColor="#dfe9ee" />
          </linearGradient>
          <linearGradient id="floor-home" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#a48467" />
            <stop offset="1" stopColor="#7d6048" />
          </linearGradient>
          <linearGradient id="desk" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#74583f" />
            <stop offset="1" stopColor="#523c2b" />
          </linearGradient>
          <radialGradient id="lamp-glow">
            <stop offset="0" stopColor="#ffe9b0" stopOpacity="0.55" />
            <stop offset="1" stopColor="#ffe9b0" stopOpacity="0" />
          </radialGradient>
          <filter id="far" x="-5%" y="-5%" width="110%" height="110%">
            <feGaussianBlur stdDeviation="5" />
          </filter>
          <filter id="near" x="-10%" y="-10%" width="120%" height="120%">
            <feGaussianBlur stdDeviation="16" />
          </filter>
        </defs>

        {/* The room is slightly out of focus; the person is sharp. */}
        <g filter="url(#far)">{office ? <Office /> : <Room />}</g>
        <g className={`person-wrap${present ? " person-present" : ""}`}>
          <Person who={partner} talking={talking} />
        </g>
        {office && <Desk />}

        {/* The frame of the glasses, close to the eye and so very soft. */}
        <rect width="1600" height="1000" fill="#0b1a24" opacity="0.1" />
        <path
          filter="url(#near)"
          fill="#07090a"
          fillRule="evenodd"
          d="M-80 -80 h1760 v1160 h-1760z M70 230 Q70 96 220 96 L1380 96 Q1530 96 1530 230 L1530 560 Q1530 900 1180 912 Q930 918 870 790 Q836 724 800 724 Q764 724 730 790 Q670 918 420 912 Q70 900 70 560z"
        />
      </svg>
      <div className="view-display">{children}</div>
    </div>
  );
}
