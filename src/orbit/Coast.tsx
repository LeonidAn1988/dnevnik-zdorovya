// Один статичный рисунок для обеих форм. Цвета и движение задаёт entry.css.
export const coast = (
  <svg className="c-scene" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" aria-hidden="true" focusable="false">
  <defs>
   <linearGradient id="c-sky" x2="0" y2="1">
    <stop stopColor="var(--sky)" stopOpacity="0"/>
    <stop offset=".67" stopColor="var(--dawn)"/>
    <stop offset="1" stopColor="var(--haze)"/>
   </linearGradient>
   <linearGradient id="c-water" x2="0" y2="1">
    <stop stopColor="var(--swell)"/>
    <stop offset=".45" stopColor="var(--tide)"/>
    <stop offset="1" stopColor="var(--deep)"/>
   </linearGradient>
   <radialGradient id="c-halo">
    <stop stopColor="#fffad4"/>
    <stop offset=".32" stopColor="#fff1bc" stopOpacity=".85"/>
    <stop offset="1" stopColor="#ffce88" stopOpacity="0"/>
   </radialGradient>
   <radialGradient id="c-reflect" cx=".5" cy="0" r=".49" gradientTransform="scale(1 1.65)">
    <stop stopColor="var(--glow)" stopOpacity=".95"/>
    <stop offset=".52" stopColor="var(--glow)" stopOpacity=".5"/>
    <stop offset="1" stopColor="var(--glow)" stopOpacity="0"/>
   </radialGradient>
   <linearGradient id="c-light" x2="1" y2="0">
    <stop stopColor="#ffe4a0" stopOpacity="0"/>
    <stop offset="1" stopColor="#fff3b1" stopOpacity=".7"/>
   </linearGradient>
   <linearGradient id="c-pole" x2="1" y2="0">
    <stop stopColor="var(--wall)"/>
    <stop offset=".47" stopColor="var(--wall)"/>
    <stop offset=".56" stopColor="var(--shade)"/>
    <stop offset="1" stopColor="var(--shade)"/>
   </linearGradient>
   <path id="c-fir" d="M0 0-3 10-1 9-5 16-3 15-7 23-4 22-10 33-5 31-12 42-2 40-2 46H2V41L12 43 6 32 10 34 4 22 7 24 3 14 5 16 1 8 3 11Z"/>
   <path id="c-star" d="M0-5 1-1 5 0 1 1 0 5-1 1-5 0-1-1Z"/>
  </defs>
  <svg width="100%" height="100%" viewBox="0 0 1000 300" preserveAspectRatio="none">
   <path fill="url(#c-sky)" d="M0 0H1000V183H0Z"/>
   <ellipse className="c-day" cx="360" cy="131" rx="310" ry="129" fill="url(#c-halo)"/>
   <g fill="var(--cloud)" opacity=".65">
    <path d="M0 55h94l61 14h52l35 5H0Z"/>
    <path d="M1000 89H840l-83 12h-99l-58 6h400Z"/>
    <path d="M400 82h58l59-8h32l36-5-42 9h-29l-45 6Z"/>
   </g>
   <path fill="var(--mist)" opacity=".68" d="M0 95h172l40 5h94l-97 5-41-4H0ZM1000 125H739l-66 6h-40l-61 8-89-5h89l58-8Z"/>
  </svg>
  <svg x="20%" y="25%" width="32%" height="33%" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet">
   <circle className="c-day" cx="50" cy="50" r="44" fill="#ffb967"/>
   <circle className="c-day" cx="50" cy="50" r="39" fill="#fffce0"/>
   <path className="c-night" fill="#fff1cb" d="M51 9a38 38 0 1 0 30 55A38 38 0 0 1 51 9"/>
  </svg>
  <svg x="0" y="0" width="100%" height="55%" viewBox="0 0 650 104" preserveAspectRatio="xMidYMid slice" className="c-night">
   <g fill="#eaf3ff" opacity=".8">
    <use href="#c-star" x="85" y="43"/><use href="#c-star" x="418" y="65"/>
    <use href="#c-star" x="583" y="34"/><use href="#c-star" x="293" y="17"/>
    <path stroke="#eaf3ff" strokeWidth="2.1" strokeLinecap="round" d="M16 57h0M49 32h0M114 85h0M161 22h0M174 73h0M228 11h0M286 67h0M335 25h0M327 55h0M381 81h0M459 31h0M482 11h0M548 63h0M596 85h0M627 44h0"/>
   </g>
  </svg>
  <svg x="46%" y="7%" width="21%" height="31%" viewBox="0 0 170 77">
   <g fill="none" stroke="var(--gull)" strokeLinecap="round" strokeWidth="4">
    <path d="M18 45Q31 42 39 54Q46 40 63 39"/>
    <path d="M67 21Q78 21 84 29Q88 21 99 19"/>
    <path d="M105 54Q111 53 116 60Q119 54 130 53" strokeWidth="3"/>
   </g>
  </svg>
  <svg width="100%" height="100%" viewBox="0 0 1000 300" preserveAspectRatio="none">
   <path fill="var(--cloud)" opacity=".65" d="M55 120h161l27 5h73l23 3H114ZM382 146h40l32-5h31l30-7 53 3-81 8-59 4Z"/>
   <path fill="var(--range)" d="M0 88 71 104 102 96 162 122 191 119 255 149 281 152 305 163 340 172 367 175 423 157 452 157 515 121 555 107 578 115 607 100 622 106 648 83 718 119 757 110 781 125 848 113 873 82 928 94 1000 70V186H0Z"/>
   <path fill="var(--snow)" opacity=".74" d="M486 138 515 121 555 107 578 115 607 100 622 106 648 83 693 107 665 98 654 104 647 97 629 118 612 107 594 124 584 123 567 131 559 118 550 125 548 118ZM122 105 162 122 191 119 221 133 192 127 182 131 161 126Z"/>
   <path fill="var(--ridge)" d="M0 91 19 84 69 95 109 118 139 125 163 133 178 146 248 156 283 169 309 172 334 184H0ZM425 182l32-11 13-9 24-2 45-18 25-2 30-10 38-1 52-13 31-3 13-8 39 10 78 6 155-43v105Z"/>
   <path fill="var(--fold)" d="M0 108 78 117 115 142 175 150 211 167 250 172 277 183H0ZM502 184 603 159 679 147 705 142 726 147 764 147 798 166 851 147 873 150 917 132 971 115 1000 120V186Z"/>
   <path fill="url(#c-water)" d="M0 180H1000V300H0Z"/>
   <path fill="url(#c-reflect)" opacity="var(--reflection)" d="M197 180H533V300H197Z"/>
   <path fill="var(--inlet)" d="M0 101 61 113 99 145 121 144 168 174 197 178 211 188 249 194H0ZM638 187 697 164 780 165 853 157 878 139 895 141 910 133 940 135 1000 112V195Z"/>
   <path fill="var(--glow)" opacity="var(--reflection)" d="M307 181h109v2H307Zm43 6h33v2h-33Zm-22 6h70l-59 3Zm-12 7h30v2h-30Zm34 3h51v3h-51Zm-10 8h41l-16 4h-30Zm22 10h34v3h-34Zm-58 8h40v2h-40Zm35 4h39l-29 4h-22Zm24 9h18v3h-18Zm-9 8h44v2h-44Zm-34 10h35v3h-35Zm24 8h36v2h-36Zm18 11h22v3h-22Zm-27 14h20v2h-20Z"/>
   <path fill="var(--foam)" opacity=".78" d="M185 197h104l-32 2h-59ZM460 187h194l-20 2H460ZM108 211h105l-37 3H88ZM248 216h61v2h-61ZM496 205h51v2h-51ZM103 232h121l-44 4h-58ZM259 247h48v2h-48ZM581 243h103v2H557ZM407 261h63v2h-63ZM213 273h85v2h-85ZM619 274h57v3h-57ZM785 259h121v3H785ZM748 288h87v3h-87Z"/>
   <path fill="var(--inlet)" opacity=".52" d="M0 195h166l-52 7 27 3-36 4H0ZM195 224h85l-20 3h-65ZM170 252h90l-38 4h-52ZM437 247h87l-22 3h-65ZM349 283h-88l12-3h76ZM545 280h-88l21 3h67ZM667 228h333v30l-135-1 56-6-160-2 41-6-76-5 55-2Z"/>
  </svg>
  <svg width="100%" height="100%" viewBox="0 0 1000 300" preserveAspectRatio="none">
   <path fill="var(--forest)" d="M619 222l48-10 15-19 48-15 33-20 38-2 68 3 28 9 50-13 53-25v99L760 230Z"/>
   <path fill="var(--slate)" d="M647 218l31-5 17-11 38-8 21-24 38 6 36-9 45 13 40-5 30 3 57-28v79l-227 1Z"/>
   <path fill="var(--sunface)" d="M646 218l19-4 18-21 45-12 38-20-10 24-37 22 12-15-26 8-8 14ZM753 196l16-18 25-8 27 2-23 13-9 23-25 13 8-24 16-14-14 3ZM889 204l25-26 17-5 26 3-32 10-12 26-24 12 9-21Z"/>
   <path fill="var(--edge)" d="M664 214l20-21 33-11-16 13-17 4ZM727 190l39-29h29l-44 13-5 9ZM766 198l18-15 9-4-10 12-12 7-6 15ZM902 192l14-15 32-6-21 7Z"/>
   <path fill="var(--inlet)" d="M735 208l32-21-19 20-7 13h-25ZM799 205l25-19-5-7 31 1 11 11-27-4-13 9-28 25ZM937 204l22-7 30-26-8 24-24 14-26 11Z"/>
   <path fill="var(--fir)" d="M603 224l45-8 40-3 15 3 36-2 21 9 47-5 12 3 41-21 31-4-21 20-13 5 35 1 25-10 58 2 25-5v21H748Z"/>
   <path fill="var(--grass)" d="M688 193l53-29 31-7 57-3 21 5 39-2 25 8 26-4 38-18 22-4v18l-67 13-38 15-28-3-16-9-53-4-19-2-26 9-19 1Z"/>
   <path fill="var(--edge)" d="M704 184l37-20 31-7 33-1-26 5-24 6 35-3-40 7ZM828 157l21 6 47-2 17 4-28 3 10 5-38-4Z"/>
   <path fill="var(--foam)" opacity=".8" d="M581 225l62-3 42 5 45 1-81 1ZM737 234l164-3 59 3Z"/>
  </svg>
  <svg x="76.5%" y="25%" width="25%" height="30%" viewBox="0 0 220 90" preserveAspectRatio="xMaxYMax meet">
   <g fill="var(--forest)">
    <use href="#c-fir" transform="translate(126 49) scale(.8)"/>
    <use href="#c-fir" transform="translate(148 30) scale(1.3)"/>
    <use href="#c-fir" transform="translate(164 42) scale(.9)"/>
    <use href="#c-fir" transform="translate(180 25) scale(1.1)"/>
    <use href="#c-fir" transform="translate(195 9) scale(1.5)"/>
    <use href="#c-fir" transform="translate(208 32) scale(.9)"/>
   </g>
  </svg>
  <svg x="65%" y="3%" width="31%" height="52%" viewBox="0 0 230 207" preserveAspectRatio="xMidYMax meet" overflow="visible">
   <path className="c-night" fill="url(#c-light)" d="M112 50-274 10V90L112 57Z"/>
   <path fill="var(--fir)" d="M79 198h76v7H79z"/>
   <path fill="url(#c-pole)" d="M96 82h39l12 117H84Z"/>
   <path fill="var(--red)" d="M93 107h44l3 30H90Z"/>
   <path fill="var(--ruby)" d="M116 107h21l3 30h-24Z"/>
   <path fill="var(--fir)" d="M85 66h61v7l-11 10H95L85 73Zm10-29h41v28H95Z"/>
   <path fill="var(--red)" d="M91 33Q94 23 115 18 135 22 140 33V37H91Z"/>
   <path fill="var(--ruby)" d="M115 18q20 4 25 15v4h-18q1-12-7-19"/>
   <path stroke="var(--fir)" strokeWidth="4" d="M115 19V5M85 51h61M86 50v18m59-18v18M90 36h51"/>
   <path fill="var(--glass)" d="M101 41h12v19h-12Zm17 0h12v19h-12Z"/>
   <path fill="var(--window)" d="M102 91h6v10h-6ZM99 145h7v12h-7ZM99 181a6 6 0 1 1 12 0v18H99Z"/>
   <path fill="var(--wall)" d="M141 163l20-14 54 18v34h-74Z"/>
   <path fill="var(--shade)" d="M165 151l48 16v34h-48Z"/>
   <path fill="var(--red)" d="M130 172l28-29h40l26 29Z"/>
   <path fill="var(--ruby)" d="M158 143l24 29h42l-26-29Z"/>
   <path fill="var(--wall)" d="M138 172l20-23 19 23Z"/>
   <path fill="var(--window)" d="M151 181h12v20h-12Zm35-3h10v12h-10Zm17 0h7v12h-7Zm-49-14h7v7h-7Z"/>
   <path fill="var(--fir)" d="M192 136h9v18l-9-6Z"/>
   <path fill="var(--forest)" d="M7 207l22-11 13-1 18 2 11-2 17 6 12 6Z"/>
   <g fill="var(--forest)">
    <use href="#c-fir" transform="translate(21 163) scale(.94)"/>
    <use href="#c-fir" transform="translate(49 133) scale(1.5)"/>
    <use href="#c-fir" transform="translate(66 159) scale(.96)"/>
   </g>
  </svg>
  <g className="c-boat">
   <svg x="32%" y="49%" width="18%" height="42%" viewBox="0 0 142 154" preserveAspectRatio="xMidYMax meet">
    <path fill="var(--foam)" opacity=".75" d="M0 113h110l24 4H21Z"/>
    <path fill="var(--sail)" opacity=".46" d="M27 120h78l-8 4H34Zm15 9h43l-7 4H38Zm21 10h32l-25 4Zm-5 9h17l-13 3Z"/>
    <path stroke="var(--hull)" strokeWidth="3" d="M72 12v91"/>
    <path fill="var(--sail)" d="M68 19Q43 73 21 96L68 93Z"/>
    <path fill="var(--jib)" d="M77 36l33 59-33-4Z"/>
    <path fill="var(--red)" d="M72 13 45 18 72 22Z"/>
    <path fill="var(--hull)" d="M16 99q42 5 105-2l-15 17H30Z"/>
    <path fill="var(--ruby)" d="M26 109q36 5 87-2l-8 7H30Z"/>
    <path fill="var(--sail)" d="M45 99l5-6h36l9 6Z"/>
   </svg>
  </g>
  <svg width="100%" height="100%" viewBox="0 0 1000 300" preserveAspectRatio="none">
   <path fill="var(--forest)" d="M0 128 40 127 78 149 84 162 122 173 132 190 185 206 0 205Z"/>
   <path fill="var(--grass)" d="M0 156 28 153 65 175 78 177 102 192 137 200 48 195 0 186Z"/>
   <path fill="var(--fir)" d="M0 171 45 177 89 207 115 208 133 232 129 242 142 249 175 252 185 263 231 280 264 300H0Z"/>
   <path fill="var(--slate)" d="M0 238l33-6 34 8 19-2 14 13 21 2 32 32 20 7-56-6-39-22-29-1-10-12Z"/>
   <path fill="var(--inlet)" d="M43 198l38 10 23 5 10 10-34-4-24-9ZM118 233l9-1 6 11-8-4ZM155 259l12-1 14 10-20-5ZM188 273l35 9 13 9Z"/>
   <path fill="var(--forest)" d="M872 300l33-5 37-21 21-1 37-15v42Z"/>
   <path fill="var(--fir)" d="M901 300l25-5 14-13 37-3 23-13v34Z"/>
  </svg>
  <svg x="-1%" y="9%" width="18%" height="57%" viewBox="0 0 172 208" preserveAspectRatio="xMinYMax meet">
   <path fill="var(--forest)" d="M0 164 30 157 49 169 73 148 116 176 129 186 157 192 172 208H0Z"/>
   <path fill="var(--fir)" d="M0 144 33 154 42 167 72 178 79 183 101 199 134 208H0Z"/>
   <g fill="var(--forest)">
    <use href="#c-fir" transform="translate(46 57) scale(2.6)"/>
    <use href="#c-fir" transform="translate(93 90) scale(2.15)"/>
    <use href="#c-fir" transform="translate(112 125) scale(1.6)"/>
    <use href="#c-fir" transform="translate(133 141) scale(1.28)"/>
    <use href="#c-fir" transform="translate(152 157) scale(.88)"/>
   </g>
   <g fill="var(--fir)">
    <use href="#c-fir" transform="translate(8 50) scale(3.3)"/>
    <use href="#c-fir" transform="translate(33 10) scale(4.2)"/>
    <use href="#c-fir" transform="translate(70 74) scale(3.15)"/>
    <use href="#c-fir" transform="translate(91 123) scale(1.97)"/>
   </g>
  </svg>
  </svg>
)
