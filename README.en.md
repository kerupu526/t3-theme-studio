# T3 Theme Studio

[한국어](README.md) · **English**

A Windows desktop app for editing T3 Code themes visually, like Figma. Your edits appear in T3 Code right away.

A theme is saved as one CSS file (CSS is the code that sets colors and shapes on screen). You don't need to know any code: you click parts of the screen and pick colors.

> Note: The app interface is in Korean only. This guide shows the exact Korean labels followed by their English meanings.

<img src="docs/images/designer.png" width="800" alt="Full T3 Theme Studio designer screen showing Layers on the left, Canvas in the center, Design on the right, Apply bar at the top, Tools and Code/Problems drawer at the bottom, and the yellow notice banner.">

Areas 1 to 7 in the screenshot are explained in [Tour of the interface](#tour-of-the-interface).

## Installation

1. Open the [GitHub Releases latest](https://github.com/kerupu526/t3-theme-studio/releases/latest) page.
2. In the **Assets** list near the bottom of the page, click `T3-Theme-Studio-Setup-<version>.exe` to download it (recommended).
   - To run without installing, download `T3-Theme-Studio-<version>-portable.exe` instead. The portable version is a single file that runs without setup.
3. Run the downloaded `Setup` file.
   - It installs for your user account, so no admin rights are needed.
   - A Start menu shortcut is added when setup finishes.

On first launch, Windows SmartScreen ("Windows protected your PC") may appear because the app is not code-signed (it has no digital signature that identifies the publisher). Click **More info**, then click **Run anyway**.

To update later, run the new `Setup` file over your existing install. If an older version (0.8 or earlier, Electron) is installed, setup removes it first. Your theme files and recent list stay intact.

### Requirements

- Windows 10 or Windows 11
- Microsoft Edge WebView2 runtime (already included in Windows 11 and recent Windows 10; the installer downloads it if missing)
- **T3 Code** (needed to apply themes for real; without it, the app still opens with a built-in mock preview)

### macOS and Linux (preview)

Starting with 1.0.3, each Release also has macOS and Linux files. They are previews that haven't been tested as much as the Windows build, so please report anything odd in [Issues](https://github.com/kerupu526/t3-theme-studio/issues).

- **macOS (Apple silicon)**: open `T3-Theme-Studio-<version>-macos-arm64.dmg` and drag the app into **Applications**. The app isn't code-signed, so if macOS says it "is damaged and can't be opened", run `xattr -cr "/Applications/T3 Theme Studio.app"` in Terminal and open it again. There is no Intel Mac build yet.
- **Linux (x86_64)**: download `T3-Theme-Studio-<version>-linux-x86_64.AppImage`, make it executable with `chmod +x`, and run it. On Debian or Ubuntu you can install the `.deb` instead.

## First 5 minutes

### 1. Create a new theme

Opening the app shows the home screen.

<img src="docs/images/home.png" width="800" alt="T3 Theme Studio home screen with New theme and Open file buttons on the left, folder navigation, theme preview cards in the center, and the active T3 Code theme at the bottom left.">

1. **새 테마** (New theme, Ctrl+N) and **파일 열기** (Open file, Ctrl+O) buttons.
2. Left navigation: switch between **최근 파일** (Recent files), **내 테마 폴더** (My themes folder), and **T3 Code 테마** (T3 Code themes).
3. Theme cards. Each card shows a small preview drawn with that theme's colors, with badges for active (`사용 중`) or open (`열려 있음`) themes.
4. **T3 Code가 지금 쓰는 테마** (Theme T3 Code is using now).

Follow these steps to create a theme:

1. Click **새 테마** (New theme) at the top left.
2. Fill in the new theme dialog.

<img src="docs/images/new-theme.png" width="520" alt="New theme dialog showing fields for Name, Base mode (Dark or Light), starting color presets, and the Create button.">

1. **이름** (Name): Enter a theme name. Korean names work too.
2. **기본 모드** (Base mode): Pick **다크** (Dark) or **라이트** (Light).
3. **시작 색** (Starting colors): Pick a preset (a ready-made color combination). Dark mode has 10 presets (T3 기본, Dracula, Nord, Tokyo Night, Catppuccin, Gruvbox, One Dark, Rosé Pine, 숲, 네온). Light mode has 8 presets (T3 기본, GitHub, Solarized, Catppuccin, 종이, 벚꽃, 민트, 라벤더).
4. **만들기** (Create): Creates the theme file and opens the designer.

New themes are saved as `.t3theme.css` files in your work folder (`C:\Users\<username>\T3Themes` by default, shown as `~\T3Themes`). An AI assistant guide (`T3-THEME-GUIDE.md`) is also created there the first time.

### 2. Change base colors and presets

When nothing is selected on the canvas (the preview screen in the center), the right **디자인** (Design) tab shows color controls.

<img src="docs/images/quick-colors.png" width="280" alt="Right Design tab showing Base colors for background, accent, and text, along with dark mode preset cards.">

1. **기본 색** (Base colors): Edit the background, accent, and text colors. Other colors such as the sidebar, cards, borders, and bubbles update automatically from these three. Colors you edited by hand in **색 역할** (Color roles) stay unchanged.
2. **프리셋** (Presets): Click a card to replace all colors for the current mode. This also replaces colors you edited by hand in **색 역할** (Color roles), so press `Ctrl+Z` if you clicked one by mistake. Switch to light mode with the sun icon on the bottom toolbar.

The refresh icon to the right of the **기본 색** (Base colors) title rebuilds every other color from the three base colors. This also replaces colors you edited by hand.

Changes are saved automatically.

### 3. Apply to T3 Code

If T3 Code is using another theme, a yellow banner appears above the canvas.

<img src="docs/images/apply.png" width="660" alt="Top shows the yellow notice banner with the Apply this theme button before applying; bottom shows the green live-syncing button after applying.">

1. Click **이 테마 적용** (Apply this theme) on the yellow banner, or **T3 Code에 적용** (Apply to T3 Code) at the top right.
2. The top-right button turns green and reads **T3 Code에 실시간 반영 중** (Live in T3 Code).

Once applied, every edit shows up in T3 Code right away. Each edit is saved to T3 Code's themes folder (`C:\Users\<name>\.t3\userdata\themes`), and T3 Code watches that folder and redraws its screen.

The two labels in the top bar mean different things:

- **T3 Code와 동기화됨** (Synced with T3 Code): your edits are saved to T3 Code's themes folder. If this theme is not applied, T3 Code's screen does not change.
- **T3 Code에 실시간 반영 중** (Live in T3 Code): T3 Code is using this theme now. Every edit changes T3 Code's screen right away.

Choose **파일 → 실시간 반영 끄기** to keep saving and previewing locally while T3 Code retains the last published version. The setting persists per file path. Replacing or deleting the separate theme background is disabled while paused. **실시간 반영 켜기** resumes publishing the current valid theme.

### 4. Style one element

Use **위치 이동** to offset an element along X or Y without moving its neighbors. Use margins to change spacing. A parent can still clip its children. Select **입력창 카드** to edit the composer outline and corner radius.

The **파일** menu can reset the selected element in the current mode, layout across both modes, or the entire designer including colors and syntax. Theme metadata, assets and handwritten CSS are kept. You can undo these resets.

Click any part of the canvas you want to style, such as a user message bubble.

<img src="docs/images/select-element.png" width="640" alt="User message bubble selected on the canvas with blue outline and size badge, showing the element path, element colors, Layer, and Size and padding controls on the right.">

1. A blue outline, label, and size badge (`156 × 47`) appear on the canvas.
2. Element path at the top right showing parent elements. Click a parent in the path, double-click the canvas, or press `Shift+Enter` to select one level up.
3. **이 요소의 색** (Colors for this element): Edit the color roles used here. Other parts that share the same role update too.
4. Style controls for this element only: **레이어** (Layer: opacity, corner radius), **크기와 여백** (Size and padding), **채우기** (Fill), **테두리** (Border), **텍스트** (Text), and **효과** (Effects). The square button inside the corner field, and the one next to **안쪽 여백** (Padding) or **바깥 여백** (Margin), splits the value so you can set each corner or side on its own, like Figma's Independent corners.

Use the **모든 모드** (All modes), **다크만** (Dark only), and **라이트만** (Light only) buttons under the path to choose which mode this element's style applies to. To change it only in dark mode, choose **다크만** (Dark only) first, then edit. Those edits go into dark mode only; light mode stays as it was. This choice stays on when you select another element, so switch back to **모든 모드** (All modes) when you are done.

## Tour of the interface

### Home screen

The app opens on the home screen. Each theme you open adds a tab to the top bar.

- **최근 파일** (Recent files): Themes you opened in the app, newest first.
- **내 테마 폴더** (My themes folder): `.t3theme.css` files in your work folder (`~\T3Themes`). Click **폴더 열기** (Open folder) at the top to open it in File Explorer.
- **T3 Code 테마** (T3 Code themes): Themes installed in T3 Code. Click one to edit it. If no `.t3theme.css` file exists yet, the app creates one in your work folder from the installed theme.
- Right-click a card (or click its `⋯` button) to open, duplicate, apply, show in folder, move to trash, or remove from recents.
- Use the buttons next to the search box to switch between card view and list view.
- Open tabs are restored the next time you start the app. Launching the app again or dropping a `.t3theme.css` file onto the window opens it in a new tab.

### Designer

Areas 1 to 7 in the first screenshot work as follows:

1. **레이어** (Layers, left panel): A tree of the parts of the T3 Code screen you can style (sidebar, chat, composer, and so on). Click one to select it. Use **레이어 찾기** (Search layers) to filter by name. A purple dot marks styled elements. Dimmed entries do not appear in the preview but still apply in T3 Code. The adjacent **에셋** (Assets) tab manages images and fonts.
2. **캔버스** (Canvas, center): Live preview of T3 Code. Zoom, pan, and click elements to select them. Dropping an image onto an element sets it as that element's background.
3. **디자인** (Design, right panel): Shows **기본 색** (Base colors) and **프리셋** (Presets) when nothing is selected. Shows **채우기** (Fill), **테두리** (Border), **텍스트** (Text), and **효과** (Effects) when an element is selected. The adjacent **색 역할** (Color roles) tab edits all 61 color roles individually.
4. **적용** (Apply, top bar): Undo, redo, **T3 Code와 동기화됨** (Synced with T3 Code) status, **코드** (Code) toggle, and **T3 Code에 적용** (Apply to T3 Code).
5. **도구** (Tools, bottom toolbar): Move tool (`V`), Hand tool (`H`), dark/light preview switch, and zoom controls.
6. **코드·문제** (Code and Problems, bottom drawer): The **코드** (Code) tab edits the full file. The **문제** (Problems) tab lists errors and warnings.
7. **알림** (Notice banner above canvas): Appears when T3 Code is using another theme. Click **이 테마 적용** (Apply this theme) to switch to the current theme.

## Common tasks

### Fill with a gradient

New gradients use OKLCH interpolation. To use the previous blending method, choose **sRGB** under **색 섞기** (Color mixing). You can save up to 24 gradients on this device.

Select an element, then click `+` next to **채우기** (Fill) or click the fill row in the right **디자인** (Design) tab.

<img src="docs/images/fill-gradient.png" width="550" alt="Fill popover set to a linear gradient with Solid, Gradient, and Image tabs, angle control, color stop bar, and the Linear gradient row on the right.">

1. The fill popover opens with **단색** (Solid), **그라데이션** (Gradient), and **이미지** (Image) tabs. Choose **그라데이션** (Gradient), pick **선형** (Linear) or **원형** (Radial), and set the angle. Click the bar to add a color stop. Drag stops or use arrow keys to move them, and press `Delete` to remove one.
   - To change a stop's color, click the stop on the bar, then click the color field below it (the swatch or a color code such as `#7aa2f7`) and pick a new color.
   - A new fill starts as a solid color. The blue-to-navy gradient in the screenshot is two stops with changed colors.
2. The **채우기** (Fill) row on the right shows `선형 그라데이션` (Linear gradient) and the canvas updates.

In the **이미지** (Image) tab, pick an asset image or the theme background image, then set its size and position.

### Add images, fonts, and a theme background image

Choose **이미지 최적화 후 추가** in Assets to resize a PNG, JPEG, WebP or AVIF file. Compare the original with the WebP, PNG or JPEG output and check the estimated CSS cost per use. Optimizing an existing asset creates a separate copy. Assign the copy to an element to use it.

Animated files become still images. JPEG flattens transparency onto white. **최적화 후 배경으로 저장** replaces the theme background and keeps the original source file.

Open the left **에셋** (Assets) tab to manage assets (image and font files added to a theme).

<img src="docs/images/assets.png" width="240" alt="Left Assets tab showing the file drop zone, CSS usage bar, and the Theme background image upload area up to 16 MB.">

1. Drag and drop or click to add images (`png`, `jpg`, `webp`, `gif`, `svg`) or fonts (`woff2`, `ttf`, `otf`). Files are saved in the `assets/` folder next to your theme. Each image can be up to 8 MB.
   - To use an image, select an element and pick the image in the **이미지** (Image) tab of **채우기** (Fill). No code needed.
   - When writing code in the Code tab, reference files as `url("./assets/filename")`. Only files you actually use are embedded when the theme is applied.
2. **CSS 사용량** (CSS usage): Shows how much of the 100,000-character CSS limit is used by assets and styles, and how much remains.
3. **테마 배경 이미지** (Theme background image): Click **올리기** (Upload) or drop an image up to 16 MB. It is saved as a separate file instead of inside CSS, so large photos do not count toward the 100,000-character limit. Pick it in the **이미지** (Image) tab of **채우기** (Fill) to use it as an element's background.

You can also drop an image directly onto an element on the canvas to set its background.

### Edit individual color roles

Open the right **색 역할** (Color roles) tab to fine-tune all 61 color roles for the current mode.

<img src="docs/images/color-roles.png" width="280" alt="Right Color roles tab showing 61 of 61 dark mode roles assigned, a search box, and grouped color pickers under Foundation.">

1. Type a name (such as `sidebar` or `말풍선`) in the search box to find a role. For terminal colors, search for `terminal` to find **터미널 글자** (Terminal text) and **터미널 배경** (Terminal background).
2. Open a group such as **기본 (Foundation)** or **브랜드 & 콘텐츠** (Brand & Content) and click a color swatch. Roles you change here are kept even if you later change **기본 색** (Base colors).

### Change a CSS selector

Select an element and open **디자인 → CSS 선택자**. The default and higher-specificity presets apply immediately. You can copy either selector. Choose **사용자 지정** to edit it, check the highlighted matches, then press Ctrl or Cmd + Enter to apply. Press Esc to cancel.

### Style chat code blocks

In **구문 강조**, choose C#, JavaScript, Java, TypeScript, Python, C, or C++. Drag the handle under the sample to resize it or double-click to reset. Languages share styles within each light or dark mode.

Click a token and open its swatch. Color and opacity changes preview in both the panel and canvas. Drag the picker by its header. Click outside or press Enter to save, or use Esc or × to cancel. Use HEX, RGB, HSB, or the eyedropper where supported. Click **+** to save a swatch. Click **삭제** and select a swatch to remove it.

The generated CSS targets the default colors in T3 Code 0.1.17 chat code blocks. Tokens sharing a color change together, including parameters and punctuation in light mode. Results can vary by language and T3 Code version. Diff views are outside the scope of these rules.

### Edit in code

Open the **코드** (Code) tab in the bottom drawer or click **코드** (Code) at the top right to edit the full `.t3theme.css` file in Monaco (the editor used in VS Code).

<img src="docs/images/code-tab.png" width="760" alt="Selected message bubble in the canvas above and the Code tab below showing its CSS rule and the Jump to dropdown.">

1. The element selected on the canvas.
2. Its CSS rule in the **코드** (Code) tab. The designer and code editor stay in sync both ways and share one undo history.
3. Click **바로 가기…** (Jump to…) to open a list that jumps to color blocks, designer-styled elements, or hand-written CSS.

- Edits save and sync 0.2 seconds after you stop typing. Press `Ctrl+S` to save right away.
- Errors and warnings have red or yellow underlines. Click **코드에서 보기** (Show in code) in the **문제** (Problems) tab to jump to that line.
- Autocomplete suggests all 61 color roles inside color blocks, app CSS variables after `var(`, and selectors outside rules.
- Write CSS that the designer does not edit (such as `@keyframes` or `@media`) at the end of the file after `@designer-end`.
- (For people writing code by hand) File layout: header (`@id`, `@name`, `@appearance`) → color blocks → `@designer-start … @designer-end` (managed by the designer) → hand-written CSS (kept as written).
- Edits made by another editor or an AI assistant sync into the app right away.

### Move tabs and panels

**레이어** (Layers), **에셋** (Assets), **디자인** (Design), **색 역할** (Color roles), **코드** (Code), and **문제** (Problems) tabs can be placed in the left, right, or bottom panel, or popped out into a new window.

- Drag a tab or use the **⋯** menu at the right end of the tab bar.
- Closing a popped-out window returns its tabs to their original panel.
- Drag a panel edge to resize it, or double-click the edge to reset its size.

### Adjust numbers

- Drag the icon or letter (`W`, `H`, etc.) on the left of a number field left or right.
- Hold `Shift` for 10x steps or `Alt` for 0.1x steps.
- Press `↑` or `↓` inside a number field to step the value.

## Keyboard shortcuts

### Home and tabs

| Shortcut | Action |
| --- | --- |
| `Ctrl+N` or `Ctrl+T` | New theme |
| `Ctrl+O` | Open file |
| `Ctrl+W` | Close current tab (saves first) |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab (`Ctrl+PageDown` / `PageUp` also work) |
| `Ctrl+1` … `Ctrl+8` | Switch to tab (`1` is Home) |
| `Ctrl+9` | Switch to last tab |
| `Ctrl+F` | Search on the home screen |

### Canvas and editing

| Shortcut | Action |
| --- | --- |
| `Ctrl+wheel` or `+` / `-` | Zoom around cursor |
| `Wheel` / `Shift+wheel` | Pan vertically / horizontally |
| `Space+drag`, middle-button drag, `H` | Pan with Hand tool |
| `V` | Move tool |
| `Shift+1` | Zoom to fit |
| `Shift+2` | Zoom to selection |
| `Shift+0` | 100% zoom |
| `Shift+Enter` or double-click | Select parent element |
| `Esc` | Deselect, close popover |
| `Ctrl+Z` / `Ctrl+Shift+Z` (`Ctrl+Y`) | Undo / redo |
| `Ctrl+S` | Save right away (in the **코드** (Code) tab; the designer saves on every edit) |

## Theme rules and limits

- Themes allow CSS only. HTML and JavaScript are not allowed.
- `@id` allows lowercase letters, digits, and hyphens (`-`) only. Built-in theme names are reserved. Korean names are romanized into an id automatically (for example, `밤바다` → `bambada`).
- Color roles accept color values only (`#hex`, `rgb()`, `oklch()`, etc.).
- `@import`, `image-set()`, `src()`, and external `url()` are blocked. Use the **에셋** (Assets) tab (`assets/` folder) instead.
- Total CSS after embedding assets is limited to 100,000 characters. Each theme file can be up to about 600 KB, and T3 Code loads up to 32 themes.
- Use small SVG or WebP (a compact image format) images and subset fonts to save space. Put large photos in **테마 배경 이미지** (Theme background image, up to 16 MB, separate from the 100,000-character limit).
- Terminal text, the file tree, and diff internals cannot be styled with CSS. Change those in the **색 역할** (Color roles) tab.

## Troubleshooting

**Q. Windows SmartScreen ("Windows protected your PC") appears on first launch.**
The app is not code-signed yet. Click **More info**, then click **Run anyway**.

**Q. My edits do not show up in T3 Code.**
T3 Code may be using a different theme. Click **이 테마 적용** (Apply this theme) on the yellow banner, or **T3 Code에 적용** (Apply to T3 Code) at the top right. Once the button turns green and shows **T3 Code에 실시간 반영 중** (Live in T3 Code), edits appear live.

**Q. The preview looks different from the real T3 Code screen.**
If T3 Code is not installed, the app shows a built-in mock screen. Install T3 Code and restart the app to see the real preview. Applying themes also requires T3 Code to be installed.

**Q. I hit the 100,000-character CSS limit.**
Large embedded images and fonts use characters quickly. Move large photos to **테마 배경 이미지** (Theme background image). Convert other images to small SVG or WebP files, and use subset fonts.

**Q. My photo is larger than 16 MB.**
Shrink it in Paint or a photo editor, or save it again as JPG or WebP, until it is under 16 MB. Screen size (for example 2560 pixels wide) is enough. Then add it as **테마 배경 이미지** (Theme background image).

**Q. CSS does not change terminal text or file tree colors.**
Terminal text, the file tree, and diff internals do not accept CSS rules. Change their colors in the right **색 역할** (Color roles) tab. Search for `terminal` to find **터미널 글자** (Terminal text) and **터미널 배경** (Terminal background).

**Q. How do I move a theme to another PC?**
Copy the `.t3theme.css` file from your work folder (`~\T3Themes` by default). If you used images or fonts, copy the `assets/` folder next to it too. The **테마 배경 이미지** (Theme background image) is not in that folder: it is saved in T3 Code's themes folder (`C:\Users\<name>\.t3\userdata\themes`) as a file such as `<id>.jpg`. The easiest way is to keep the original photo and add it again with **올리기** (Upload) on the new PC.

**Q. How do I update the installed app?**
Download the new `T3-Theme-Studio-Setup-<version>.exe` from [GitHub Releases latest](https://github.com/kerupu526/t3-theme-studio/releases/latest) and run it. It installs over the previous version while keeping your themes and recent list.

## For developers

For building from source, running tests, and releasing, see the [developer guide](docs/DEVELOPMENT.md) (in Korean).

## License

[MIT](LICENSE) License. The T3 Code preview markup (`media/t3-preview.json`) is derived from T3 Code (MIT, (c) T3 Tools), and icons come from Tabler Icons (MIT). T3 Code's CSS is not bundled with this app; it is read from your local T3 Code installation.
