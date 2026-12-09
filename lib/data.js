// Facts about T3 Code's theme system, read from the app bundle (T3 Code Beta).
const { ROLES, STOCK } = require("./palettes");

// Role groups as the in-app theme editor shows them (labels translated).
const GROUPS = [
  { title: "기본 (Foundation)", roles: [
    ["canvas", "앱 배경 (필수 · accent와 함께 전체 팔레트 파생)"],
    ["chrome", "창 테두리/타이틀바 배경"],
    ["toolbar", "툴바 배경"],
    ["toolbarForeground", "툴바 글자"],
    ["toolbarBorder", "툴바 테두리"],
    ["toolbarControl", "툴바 버튼"],
    ["toolbarControlForeground", "툴바 버튼 글자"],
    ["toolbarControlHover", "툴바 버튼 hover"],
    ["surface", "카드/패널 표면"],
    ["surfaceRaised", "떠 있는 표면"],
    ["surfaceOverlay", "팝오버/오버레이"],
    ["text", "본문 글자"],
    ["textMuted", "흐린 글자"],
    ["border", "테두리"],
    ["input", "입력창 테두리"],
  ]},
  { title: "브랜드 & 콘텐츠", roles: [
    ["focus", "포커스 링"],
    ["accent", "강조색 (필수)"],
    ["accentForeground", "강조색 위 글자"],
    ["secondary", "보조 표면"],
    ["secondaryForeground", "보조 표면 글자"],
    ["muted", "약한 표면"],
    ["mutedForeground", "약한 글자"],
    ["placeholder", "placeholder"],
    ["secondaryLabel", "보조 라벨"],
    ["iconMuted", "흐린 아이콘"],
    ["accentSurface", "하이라이트 표면"],
    ["accentSurfaceForeground", "하이라이트 글자"],
    ["messageSurface", "사용자 메시지 말풍선"],
    ["messageForeground", "사용자 메시지 글자"],
    ["messageAction", "주 버튼 (전송 등)"],
    ["messageActionForeground", "주 버튼 글자"],
    ["messageActionHover", "주 버튼 hover"],
    ["codeBackground", "코드 배경"],
    ["codeForeground", "코드 글자"],
  ]},
  { title: "상태", roles: [
    ["error", "오류"], ["errorForeground", "오류 글자"], ["errorSurface", "오류 표면"],
    ["warning", "경고"], ["warningForeground", "경고 글자"], ["warningSurface", "경고 표면"],
    ["update", "업데이트"], ["updateForeground", "업데이트 글자"], ["updateSurface", "업데이트 표면"],
  ]},
  { title: "검색", roles: [
    ["searchMatchBackground", "검색 결과 배경"], ["searchMatchForeground", "검색 결과 글자"],
    ["searchMatchActiveBackground", "현재 결과 배경"], ["searchMatchActiveForeground", "현재 결과 글자"],
  ]},
  { title: "사이드바", roles: [
    ["sidebar", "사이드바 배경"], ["sidebarForeground", "사이드바 글자"],
    ["sidebarMutedForeground", "사이드바 흐린 글자"], ["sidebarControlSurface", "사이드바 컨트롤"],
    ["sidebarRowHover", "행 hover"], ["sidebarRowActive", "행 active"],
    ["sidebarRowSelected", "행 선택됨"], ["sidebarBorder", "사이드바 테두리"],
  ]},
  { title: "터미널", roles: [
    ["terminalBackground", "터미널 배경"], ["terminalForeground", "터미널 글자"],
    ["terminalCursor", "커서"], ["terminalSelection", "선택 영역"],
    ["terminalScrollbar", "스크롤바"], ["terminalScrollbarHover", "스크롤바 hover"],
  ]},
];

const ROLE_LABEL = Object.fromEntries(GROUPS.flatMap((g) => g.roles));
for (const r of ROLES) if (!ROLE_LABEL[r]) ROLE_LABEL[r] = r;

// CSS variables the app defines from roles (app var -> role). Usable in custom CSS.
const APP_VARS = {
  background: "canvas", foreground: "text", card: "surface", "card-foreground": "text",
  popover: "surfaceOverlay", "popover-foreground": "text", "surface-raised": "surfaceRaised",
  primary: "messageAction", "primary-foreground": "messageActionForeground",
  secondary: "secondary", "secondary-foreground": "secondaryForeground",
  muted: "muted", "muted-foreground": "mutedForeground", placeholder: "placeholder",
  "secondary-label": "secondaryLabel", "icon-muted": "iconMuted",
  accent: "accentSurface", "accent-foreground": "accentSurfaceForeground",
  destructive: "error", "destructive-foreground": "errorForeground",
  error: "error", "error-foreground": "errorForeground", "error-surface": "errorSurface",
  warning: "warning", "warning-foreground": "warningForeground", "warning-surface": "warningSurface",
  update: "update", "update-foreground": "updateForeground", "update-surface": "updateSurface",
  message: "messageSurface", "message-foreground": "messageForeground",
  "message-action": "messageAction", "message-action-foreground": "messageActionForeground",
  "message-action-hover": "messageActionHover",
  sidebar: "sidebar", "sidebar-foreground": "sidebarForeground",
  "sidebar-muted-foreground": "sidebarMutedForeground",
  "sidebar-control-surface": "sidebarControlSurface", "sidebar-row-hover": "sidebarRowHover",
  "sidebar-row-active": "sidebarRowActive", "sidebar-row-selected": "sidebarRowSelected",
  "sidebar-border": "sidebarBorder", border: "border", input: "input", ring: "focus",
};

// Selectors T3 Code promises to keep stable between releases.
const SELECTORS = [
  ['[data-slot="sidebar"]', "앱 사이드바"],
  ['[data-slot="sidebar-inner"]', "사이드바 표면"],
  ["[data-thread-item]", "사이드바 스레드 행"],
  ['[data-slot="project-monogram"]', "프로젝트 아이콘 (svg 안에 타일)"],
  ["[data-chat-header]", "채팅 헤더"],
  ['[data-workspace-area="conversation"]', "채팅 영역 (메시지 뒤 배경)"],
  [".messages-timeline-scroll", "채팅 스크롤러"],
  ["[data-timeline-row-kind]", '채팅 행 (="message", ="work" 등)'],
  ['[data-message-role="user"]', "사용자 메시지 행"],
  ["[data-user-message-bubble]", "사용자 메시지 말풍선"],
  ['[data-message-role="assistant"]', "어시스턴트 메시지 행"],
  [".chat-markdown", "어시스턴트 텍스트"],
  [".chat-markdown-codeblock", "코드 블록"],
  ["[data-chat-composer-form]", "입력창(composer)"],
  ['[data-slot="composer-host"]', "입력창 카드"],
  [".composer-tiptap", "입력창 텍스트"],
  ["[data-thread-details-card]", "스레드 상세 카드"],
  ["[data-thread-terminal-drawer]", "터미널 서랍"],
  ["[data-settings-page-scroll]", "설정 페이지"],
  ['[data-slot="button"]', "버튼"],
  ['[data-slot="input"]', "텍스트 입력"],
  ['[data-slot="switch"]', "스위치"],
  ['[data-slot="select-trigger"]', "셀렉트"],
  ['[data-slot="dialog-popup"]', "다이얼로그"],
  ['[data-slot="popover-popup"]', "팝오버"],
  ['[data-slot="menu-popup"]', "메뉴"],
  ['[data-slot="tooltip-popup"]', "툴팁"],
  ['[data-slot="scroll-area-scrollbar"]', "오버레이 스크롤바"],
  ['[data-slot="scroll-area-thumb"]', "오버레이 스크롤바 thumb"],
  ["svg.lucide", "아이콘 (stroke-width 등으로 변경)"],
  ["::-webkit-scrollbar", "네이티브 스크롤바"],
  ["::-webkit-scrollbar-thumb", "네이티브 스크롤바 thumb"],
];

const RESERVED_IDS = new Set([
  "system", "light", "dark", "t3-code", "t3-chat", "grove", "ocean", "ember", "iris",
  "t3-chat-dark", "t3-grove", "t3-ocean", "t3-ember", "t3-iris",
]);

const LIMITS = {
  cssChars: 100000,     // `css` field cap
  fileBytes: 616384,    // per theme file (6 * 100000 + 16384)
  totalBytes: 2097152,  // all theme files together
  maxThemes: 32,
  imageBytes: 16777216, // background image
};

// One-click starting palettes: background, accent, text. The other roles are derived (model.derivePalette).
const PRESETS = {
  dark: [
    { name: "T3 기본", canvas: "#0a0a0a", accent: "#346bf1", text: "#f5f5f5" },
    { name: "Dracula", canvas: "#282a36", accent: "#bd93f9", text: "#f8f8f2" },
    { name: "Nord", canvas: "#2e3440", accent: "#88c0d0", text: "#eceff4" },
    { name: "Tokyo Night", canvas: "#1a1b26", accent: "#7aa2f7", text: "#c0caf5" },
    { name: "Catppuccin", canvas: "#1e1e2e", accent: "#cba6f7", text: "#cdd6f4" },
    { name: "Gruvbox", canvas: "#282828", accent: "#fe8019", text: "#ebdbb2" },
    { name: "One Dark", canvas: "#282c34", accent: "#61afef", text: "#abb2bf" },
    { name: "Rosé Pine", canvas: "#191724", accent: "#ebbcba", text: "#e0def4" },
    { name: "숲", canvas: "#121a16", accent: "#4ade80", text: "#e3ede6" },
    { name: "네온", canvas: "#0b0614", accent: "#ff2d95", text: "#f3eaff" },
  ],
  light: [
    { name: "T3 기본", canvas: "#fcfcfc", accent: "#1b4ed8", text: "#27272a" },
    { name: "GitHub", canvas: "#ffffff", accent: "#0969da", text: "#1f2328" },
    { name: "Solarized", canvas: "#fdf6e3", accent: "#268bd2", text: "#586e75" },
    { name: "Catppuccin", canvas: "#eff1f5", accent: "#8839ef", text: "#4c4f69" },
    { name: "종이", canvas: "#f7f3ea", accent: "#b45309", text: "#2b2a28" },
    { name: "벚꽃", canvas: "#fff7f9", accent: "#e11d74", text: "#3b2730" },
    { name: "민트", canvas: "#f3fbf8", accent: "#0f9f7a", text: "#1d2b27" },
    { name: "라벤더", canvas: "#f7f5ff", accent: "#6d4aff", text: "#2a2640" },
  ],
};

module.exports = { ROLES, STOCK, GROUPS, ROLE_LABEL, APP_VARS, SELECTORS, RESERVED_IDS, LIMITS, PRESETS };
