/**
 * Questline Preview v2
 *
 * Renders a ZIP exported by the Questline plugin (v2 format).
 * Supports: background, header, rewards, quest card, quests,
 *           button-primary/claim/close, quest title/description,
 *           progress bar bg/fill/text, timer.
 */

'use strict';

// ── State ────────────────────────────────────────────────────────────────────

const previewState = {
  questState: 'active',
  headerState: 'active',
  rewardsState: 'active',
  rewardSlotCount: null,
  questCardState: 'quest',
  buttonType: 'primary',
  buttonState: 'default',
  progress: 60,
};

let json = null;       // parsed positions.json
let imgUrls = {};      // filename → object URL

const DEFAULT_QUEST_MOTION = {
  active: {
    durationMs: 1400,
    scale: 1.04,
    easing: 'ease-in-out',
  },
  lockedInteraction: {
    durationMs: 420,
    rotationDegrees: 5,
    easing: 'ease-out',
  },
  unclaimed: {
    durationMs: 900,
    repeatDelayMs: 1800,
    easing: 'ease-in-out',
  },
};

// ── DOM refs ─────────────────────────────────────────────────────────────────

const zipInput   = document.getElementById('zipInput');
const zipInput2  = document.getElementById('zipInput2');
const controls   = document.getElementById('controls');
const frame      = document.getElementById('frame');
const frameScaler  = document.getElementById('frameScaler');
const frameWrapper = document.getElementById('frameWrapper');
const emptyState   = document.getElementById('emptyState');
const metaDisplay  = document.getElementById('metaDisplay');
const progressSlider = document.getElementById('progressSlider');
const progressVal    = document.getElementById('progressVal');

// ── ZIP loading ───────────────────────────────────────────────────────────────

async function loadZip(file) {
  if (!file) return;
  // Revoke previous object URLs
  Object.values(imgUrls).forEach(URL.revokeObjectURL);
  imgUrls = {};

  let zip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch {
    alert('Could not read ZIP file. Make sure it was exported by the Questline plugin.');
    return;
  }

  // Prefer positions_full.json (includes image URLs); fall back to positions.json
  let jsonFile = zip.file('positions_full.json')
             ?? zip.file('positions.json')
             ?? zip.file(/positions.*\.json$/)[0]
             ?? null;
  if (!jsonFile) {
    alert('positions.json not found in ZIP.');
    return;
  }

  json = JSON.parse(await jsonFile.async('text'));

  // Extract all images
  const imgFiles = zip.file(/\.(png|webp)$/i);
  await Promise.all(imgFiles.map(async (f) => {
    const bytes = await f.async('uint8array');
    const ext   = f.name.split('.').pop().toLowerCase();
    const mime  = ext === 'webp' ? 'image/webp' : 'image/png';
    const blob  = new Blob([bytes], { type: mime });
    // Store under both full path and basename for flexible lookup
    const basename = f.name.split('/').pop();
    imgUrls[f.name]  = URL.createObjectURL(blob);
    imgUrls[basename] = imgUrls[f.name];
  }));

  showControls();
  render();
  showMeta();
}

function resolveImg(name) {
  if (!name) return null;
  return imgUrls[name] ?? imgUrls[name.split('/').pop()] ?? null;
}

// ── Controls visibility ───────────────────────────────────────────────────────

function showControls() {
  controls.hidden = false;
  emptyState.hidden = true;
  frameWrapper.hidden = false;

  document.getElementById('grpHeader').hidden    = !json.header;
  document.getElementById('grpRewards').hidden   = !json.rewards;
  document.getElementById('grpQuestCard').hidden = !json.questCard;
  const hasButtons = Boolean(json.buttonPrimary || json.buttonClaim || json.buttonClose);
  document.getElementById('grpButtonType').hidden = !hasButtons;
  document.getElementById('grpButton').hidden = !hasButtons;
  document.getElementById('grpProgress').hidden  = !(json.progressBg || json.progressFill || json.progressText);

  // Show only button types included in the ZIP and select a valid default.
  const buttonTypeGroup = document.querySelector('[data-group="buttonType"]');
  const availableButtonTypes = [];
  buttonTypeGroup.querySelectorAll('.chip').forEach(chip => {
    const available = Boolean(json[chip.dataset.field]);
    chip.hidden = !available;
    if (available) availableButtonTypes.push(chip.dataset.value);
  });
  if (!availableButtonTypes.includes(previewState.buttonType)) {
    previewState.buttonType = availableButtonTypes[0] ?? 'primary';
  }
  buttonTypeGroup.querySelectorAll('.chip').forEach(chip => {
    chip.classList.toggle('active', chip.dataset.value === previewState.buttonType);
  });

  // v2.3 exposes a responsive count range. Older v2.2 ZIPs expose one chip per
  // captured slot layout.
  const rewardSlotGroup = document.querySelector('[data-group="rewardSlotCount"]');
  const slotsContainer = json.rewards?.slotsContainer;
  let availableRewardSlotCounts;
  if (slotsContainer) {
    const minItems = Math.max(1, Math.floor(Number(slotsContainer.minItems) || 1));
    const maxItems = Math.max(minItems, Math.floor(Number(slotsContainer.maxItems) || minItems));
    availableRewardSlotCounts = Array.from(
      { length: maxItems - minItems + 1 },
      (_, index) => String(minItems + index),
    );
  } else {
    availableRewardSlotCounts = Object.keys(json.rewards?.slots ?? {})
      .filter(count => Array.isArray(json.rewards.slots[count]) && json.rewards.slots[count].length > 0)
      .sort((a, b) => Number(a) - Number(b));
  }
  document.getElementById('grpRewardSlots').hidden = availableRewardSlotCounts.length === 0;
  const figmaSelectedCount = String(json.rewards?.selectedSlotCount ?? '');
  previewState.rewardSlotCount = availableRewardSlotCounts.includes(figmaSelectedCount)
    ? figmaSelectedCount
    : availableRewardSlotCounts[availableRewardSlotCounts.length - 1] ?? null;
  rewardSlotGroup.innerHTML = '';
  availableRewardSlotCounts.forEach(count => {
    const chip = document.createElement('button');
    chip.className = 'chip';
    chip.dataset.value = count;
    chip.textContent = count;
    chip.classList.toggle('active', count === previewState.rewardSlotCount);
    rewardSlotGroup.appendChild(chip);
  });

  // Dynamically load any Google Fonts referenced in the JSON
  loadFontsFromJson();
}

/**
 * Scan JSON for fontFamily values and inject them as Google Fonts.
 * Handles fonts not pre-loaded in index.html (e.g. Lato, Oswald, etc.)
 */
function loadFontsFromJson() {
  const families = new Set();
  const textFields = ['questTitle', 'questDescription', 'progressText'];
  textFields.forEach(field => {
    const ff = json[field]?.fontFamily;
    if (ff) families.add(ff);
  });
  if (json.timer?.textStyle?.fontFamily) families.add(json.timer.textStyle.fontFamily);
  Object.values(json.rewards?.templates ?? {}).forEach(template => {
    Object.values(template.texts ?? {}).forEach(textStyle => {
      if (textStyle.fontFamily) families.add(textStyle.fontFamily);
    });
  });

  families.forEach(family => {
    const id = `gfont-${family.replace(/\s+/g, '-')}`;
    if (document.getElementById(id)) return; // already loaded
    const url = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}:wght@300;400;500;600;700;800;900&display=swap`;
    const link = document.createElement('link');
    link.id = id;
    link.rel = 'stylesheet';
    link.href = url;
    document.head.appendChild(link);
  });
}

function showMeta() {
  const id  = json.questlineId ?? json.collectablesId ?? '—';
  const fmt = json.metadata?.exportFormat ?? '?';
  const ver = json.metadata?.version ?? '?';
  const n   = json.metadata?.totalQuests
    ?? json.metadata?.totalCollectables
    ?? json.quests?.length
    ?? json.collectables?.length
    ?? 0;
  metaDisplay.textContent = `${id} · ${n} quests · ${fmt.toUpperCase()} · v${ver}`;
}

// ── Rendering ─────────────────────────────────────────────────────────────────

function render() {
  if (!json) return;

  const fw = json.frameSize?.width  ?? 366;
  const fh = json.frameSize?.height ?? 661;

  // Scale to fit the preview area (capped at 1 — never larger than native size).
  const area   = document.querySelector('.preview-area');
  const maxW   = area.clientWidth  - 48;
  const maxH   = area.clientHeight - 48;
  const scale  = Math.min(maxW / fw, maxH / fh, 1);

  frame.style.width  = `${fw}px`;
  frame.style.height = `${fh}px`;
  frameScaler.style.width  = `${fw * scale}px`;
  frameScaler.style.height = `${fh * scale}px`;
  frameScaler.style.transform = `scale(${scale})`;
  frameScaler.style.transformOrigin = 'top left';

  frame.innerHTML = '';

  renderBackground();
  renderRewards();
  renderQuestCard();
  renderQuests();
  renderHeader();

  // Quest-card-specific elements — only visible when the card shows the active quest state.
  // For 'claim', 'claimed', 'timesup' the card image itself communicates the state; these
  // dynamic overlays (title, description, progress) are hidden.
  if (previewState.questCardState === 'quest') {
    renderProgressBg();
    renderProgressFill();
    renderProgressText();
    renderQuestTitle();
    renderQuestDescription();
  }
  renderTimer();
  const selectedButton = {
    primary: json.buttonPrimary,
    claim: json.buttonClaim,
    close: json.buttonClose,
  }[previewState.buttonType];
  renderButton(selectedButton, `button-${previewState.buttonType}`, 1055);
}

// ── Element helpers ───────────────────────────────────────────────────────────

/**
 * Place an element using center-based bounds (x,y = center of element).
 */
function placeCenter(el, bounds, zIndex) {
  el.style.position = 'absolute';
  el.style.left   = `${bounds.x - bounds.width / 2}px`;
  el.style.top    = `${bounds.y - bounds.height / 2}px`;
  el.style.width  = `${bounds.width}px`;
  el.style.height = `${bounds.height}px`;
  if (bounds.rotation) el.style.transform = `rotate(${bounds.rotation}deg)`;
  if (zIndex != null)  el.style.zIndex = zIndex;
}

function imgEl(src, bounds, zIndex, extraClass) {
  if (!src) return null;
  const el = document.createElement('div');
  el.className = 'el' + (extraClass ? ' ' + extraClass : '');
  placeCenter(el, bounds, zIndex);
  const img = document.createElement('img');
  img.src = src;
  img.alt = '';
  el.appendChild(img);
  return el;
}

function append(el) {
  if (el) frame.appendChild(el);
}

// Pick the correct stateful image URL from a button/rewards/questCard export block.
function pickStateImg(block, stateKey) {
  if (!block) return null;
  const map = {
    // button keys
    defaultImg:  'default',  disabledImg: 'disabled',
    hoverImg:    'hover',    activeImg:   'active',
    // rewards
    claimedImg:  'claimed',
    // questCard
    questImg:    'quest', claimImg: 'claim', claimedImg2: 'claimed', timesupImg: 'timesup',
  };
  // Find a key where the state value matches stateKey
  for (const [prop, val] of Object.entries(map)) {
    if (val === stateKey && block[prop]) return resolveImg(block[prop]);
  }
  return null;
}

// ── Individual element renderers ──────────────────────────────────────────────

function renderBackground() {
  if (!json.background?.exportUrl) return;
  const src = resolveImg(json.background.exportUrl);
  if (!src) return;
  const fw = json.frameSize?.width  ?? 366;
  const fh = json.frameSize?.height ?? 661;
  const el = document.createElement('div');
  el.className = 'el';
  el.style.cssText = `position:absolute;left:0;top:0;width:${fw}px;height:${fh}px;z-index:0;`;
  const img = document.createElement('img');
  img.src = src; img.alt = '';
  el.appendChild(img);
  frame.appendChild(el);
}

function renderHeader() {
  if (!json.header) return;
  const state = previewState.headerState;
  const stateImage = {
    active: json.header.activeImg,
    success: json.header.successImg,
    fail: json.header.failImg,
  }[state];
  const src = resolveImg(stateImage)
    ?? resolveImg(json.header.activeImg)
    ?? resolveImg(json.header.imgUrl);
  if (!src) return;
  const bounds = json.header.stateBounds?.[state]
    ?? json.header.stateBounds?.active
    ?? json.header.bounds;
  if (!bounds) return;
  append(imgEl(src, bounds, json.header.zIndex ?? 1100));
}

function renderRewards() {
  if (!json.rewards) return;
  const s   = previewState.rewardsState;         // 'active' | 'claimed'
  const src = resolveImg(s === 'claimed' ? json.rewards.claimedImg : json.rewards.activeImg)
           ?? resolveImg(json.rewards.activeImg);
  const bounds = json.rewards.stateBounds?.[s] ?? json.rewards.stateBounds?.active;
  if (!bounds) return;

  const layer = document.createElement('div');
  layer.style.cssText = `position:absolute;inset:0;z-index:${json.rewards.zIndex ?? 1050};pointer-events:none;`;
  if (src) {
    const background = imgEl(src, bounds);
    if (background) layer.appendChild(background);
  }

  const templates = json.rewards.templates;
  if (json.rewards.slotsContainer && templates) {
    renderResponsiveRewardItems(layer, json.rewards.slotsContainer, templates, s);
    frame.appendChild(layer);
    return;
  }

  // Legacy v2.2 compatibility: render the captured fixed slot positions.
  const availableCounts = Object.keys(json.rewards.slots ?? {})
    .map(Number)
    .filter(Number.isFinite);
  const previewCount = Number(previewState.rewardSlotCount);
  const selectedCount = (availableCounts.includes(previewCount) ? previewCount : 0)
    || Number(json.rewards.selectedSlotCount)
    || (availableCounts.length > 0 ? Math.max(...availableCounts) : 1);
  const positions = json.rewards.slots?.[String(selectedCount)];
  if (templates && positions) {
    const templateKeys = Object.keys(templates);
    const opacity = json.rewards.statePresentation?.[s]?.itemOpacity
      ?? (s === 'claimed' ? 0.32 : 1);
    positions.forEach((slot, index) => {
      const requestedKey = String(slot.templateKey ?? '').trim().toLowerCase();
      const rewardType = requestedKey
        ? templateKeys.find(key => key.trim().toLowerCase() === requestedKey)
        : templateKeys[index % Math.max(templateKeys.length, 1)];
      const template = templates[rewardType];
      if (!template) return;

      const slotEl = document.createElement('div');
      slotEl.className = 'el reward-template-el';
      placeCenter(slotEl, {
        x: slot.x,
        y: slot.y,
        width: slot.w,
        height: slot.h,
      });
      slotEl.style.overflow = 'visible';
      slotEl.style.opacity = opacity;
      slotEl.appendChild(buildRewardTemplateSvg(template, rewardType, slot.texts ?? {}, index));
      layer.appendChild(slotEl);

      if (s === 'claimed') {
        const indicatorSrc = resolveImg(json.rewards.statePresentation?.indicatorImg);
        const indicatorSize = json.rewards.statePresentation?.indicatorSize;
        if (indicatorSrc && indicatorSize) {
          const scaleX = slot.w / Math.max(template.templateSize?.w ?? slot.w, 1);
          const scaleY = slot.h / Math.max(template.templateSize?.h ?? slot.h, 1);
          const indicatorScale = Math.min(scaleX, scaleY);
          const indicatorBounds = {
            x: slot.x - slot.w / 2 + (template.iconPosition?.x ?? 0) * scaleX,
            y: slot.y - slot.h / 2 + (template.iconPosition?.y ?? 0) * scaleY,
            width: indicatorSize.w * indicatorScale,
            height: indicatorSize.h * indicatorScale,
          };
          const indicatorEl = imgEl(indicatorSrc, indicatorBounds, null, 'reward-claimed-indicator');
          if (indicatorEl) {
            indicatorEl.style.opacity = '1';
            layer.appendChild(indicatorEl);
          }
        }
      }
    });
  }

  frame.appendChild(layer);
}

function flexAlignment(value, fallback = 'flex-start') {
  return {
    MIN: 'flex-start',
    CENTER: 'center',
    MAX: 'flex-end',
    BASELINE: 'baseline',
    SPACE_BETWEEN: 'space-between',
  }[value] ?? fallback;
}

function renderResponsiveRewardItems(layer, container, templates, state) {
  const templateKeys = Object.keys(templates);
  if (templateKeys.length === 0) return;

  const minItems = Math.max(1, Math.floor(Number(container.minItems) || 1));
  const maxItems = Math.max(minItems, Math.floor(Number(container.maxItems) || minItems));
  const requestedCount = Number(previewState.rewardSlotCount)
    || Number(json.rewards.selectedSlotCount)
    || maxItems;
  const count = Math.max(minItems, Math.min(maxItems, requestedCount));
  const bounds = container.bounds;
  if (!bounds) return;

  const padding = container.padding ?? {};
  const preferredGap = Math.max(0, Number(container.preferredGap) || 0);
  const itemOpacity = json.rewards.statePresentation?.[state]?.itemOpacity
    ?? (state === 'claimed' ? 0.32 : 1);
  const row = document.createElement('div');
  row.className = 'reward-slots-responsive';
  row.style.position = 'absolute';
  row.style.left = `${bounds.x - bounds.w / 2}px`;
  row.style.top = `${bounds.y - bounds.h / 2}px`;
  row.style.width = `${bounds.w}px`;
  row.style.height = `${bounds.h}px`;
  row.style.boxSizing = 'border-box';
  row.style.display = 'flex';
  row.style.flexDirection = 'row';
  row.style.alignItems = flexAlignment(container.counterAxisAlignItems);
  row.style.justifyContent = flexAlignment(container.primaryAxisAlignItems, 'center');
  row.style.gap = `${preferredGap}px`;
  row.style.padding = `${padding.top ?? 0}px ${padding.right ?? 0}px ${padding.bottom ?? 0}px ${padding.left ?? 0}px`;
  row.style.overflow = 'visible';

  for (let index = 0; index < count; index += 1) {
    const rewardType = templateKeys[index % templateKeys.length];
    row.appendChild(buildResponsiveRewardItem(
      templates[rewardType],
      rewardType,
      state,
      itemOpacity,
    ));
  }
  layer.appendChild(row);

  const fitGap = () => {
    if (!row.isConnected) return;
    const items = Array.from(row.querySelectorAll('[data-reward-item]'));
    if (items.length <= 1) {
      row.style.gap = '0px';
      return;
    }
    const styles = window.getComputedStyle(row);
    const availableWidth = row.clientWidth
      - (Number.parseFloat(styles.paddingLeft) || 0)
      - (Number.parseFloat(styles.paddingRight) || 0);
    const itemsWidth = items.reduce(
      (total, item) => total + item.getBoundingClientRect().width,
      0,
    );
    const fittingGap = Math.max(0, (availableWidth - itemsWidth) / (items.length - 1));
    row.style.gap = `${Math.min(preferredGap, fittingGap)}px`;
  };
  requestAnimationFrame(fitGap);
  void document.fonts?.ready.then(fitGap);
}

function buildResponsiveRewardItem(template, rewardType, state, itemOpacity) {
  const layout = template.layout ?? {};
  const item = document.createElement('div');
  item.dataset.rewardItem = '';
  item.style.position = 'relative';
  item.style.display = 'inline-flex';
  item.style.flex = '0 0 auto';
  item.style.flexDirection = layout.layoutMode === 'HORIZONTAL' ? 'row' : 'column';
  item.style.justifyContent = flexAlignment(layout.primaryAxisAlignItems);
  item.style.alignItems = flexAlignment(layout.counterAxisAlignItems, 'center');
  item.style.gap = `${Math.max(0, Number(layout.itemSpacing) || 0)}px`;
  item.style.width = 'max-content';
  item.style.height = 'max-content';

  const iconSize = template.iconSize ?? { w: 0, h: 0 };
  const iconWrap = document.createElement('div');
  iconWrap.style.position = 'relative';
  iconWrap.style.flex = '0 0 auto';
  iconWrap.style.width = `${iconSize.w}px`;
  iconWrap.style.height = `${iconSize.h}px`;

  const icon = document.createElement('img');
  icon.src = resolveImg(template.icon) ?? '';
  icon.alt = '';
  icon.style.display = 'block';
  icon.style.width = '100%';
  icon.style.height = '100%';
  icon.style.objectFit = 'contain';
  icon.style.opacity = String(itemOpacity);
  iconWrap.appendChild(icon);

  if (state === 'claimed') {
    const indicatorSrc = resolveImg(json.rewards.statePresentation?.indicatorImg);
    const indicatorSize = json.rewards.statePresentation?.indicatorSize;
    if (indicatorSrc && indicatorSize) {
      const indicator = document.createElement('img');
      indicator.className = 'reward-claimed-indicator';
      indicator.src = indicatorSrc;
      indicator.alt = '';
      indicator.style.position = 'absolute';
      indicator.style.left = '50%';
      indicator.style.top = '50%';
      indicator.style.width = `${indicatorSize.w}px`;
      indicator.style.height = `${indicatorSize.h}px`;
      indicator.style.transform = 'translate(-50%, -50%)';
      indicator.style.objectFit = 'contain';
      indicator.style.opacity = '1';
      iconWrap.appendChild(indicator);
    }
  }
  item.appendChild(iconWrap);

  const textWrap = document.createElement('div');
  textWrap.style.display = 'inline-flex';
  textWrap.style.flex = '0 0 auto';
  textWrap.style.flexDirection = 'column';
  textWrap.style.alignItems = 'center';
  textWrap.style.width = 'max-content';
  textWrap.style.height = 'max-content';
  textWrap.style.opacity = String(itemOpacity);
  Object.entries(template.texts ?? {})
    .sort(([, a], [, b]) => (a.position?.y ?? 0) - (b.position?.y ?? 0))
    .forEach(([textKey, textStyle]) => {
      textWrap.appendChild(buildResponsiveRewardText(
        textStyle,
        rewardDefaultText(rewardType, textKey),
      ));
    });
  item.appendChild(textWrap);
  return item;
}

function buildResponsiveRewardText(textStyle, fallbackText) {
  const text = document.createElement('span');
  const fill = textStyle.fill;
  text.style.display = 'block';
  text.style.width = 'max-content';
  text.style.maxWidth = 'none';
  text.style.whiteSpace = 'pre-line';
  text.style.textAlign = {
    LEFT: 'left',
    RIGHT: 'right',
    CENTER: 'center',
  }[textStyle.textAlignHorizontal] ?? 'center';
  text.style.fontFamily = textStyle.fontFamily
    ? `"${textStyle.fontFamily}", sans-serif`
    : 'sans-serif';
  text.style.fontSize = `${textStyle.fontSize ?? 14}px`;
  text.style.fontWeight = String(textStyle.fontWeight ?? 400);
  text.style.lineHeight = `${textStyle.lineHeightPx ?? (textStyle.fontSize ?? 14) * 1.2}px`;
  text.style.letterSpacing = `${textStyle.letterSpacingPx ?? 0}px`;
  if (fill?.type === 'gradient' && fill.gradient?.stops?.length) {
    const stops = fill.gradient.stops
      .map(stop => `${colorToCSS(stop.color)} ${stop.position * 100}%`)
      .join(', ');
    text.style.backgroundImage = `linear-gradient(${fill.gradient.rotation ?? 180}deg, ${stops})`;
    text.style.backgroundClip = 'text';
    text.style.webkitBackgroundClip = 'text';
    text.style.color = 'transparent';
    text.style.webkitTextFillColor = 'transparent';
  } else {
    text.style.color = fill?.color ? colorToCSS(fill.color) : '#fff';
  }
  if (textStyle.stroke?.color) {
    text.style.webkitTextStroke = `${textStyle.stroke.width ?? 1}px ${textStyle.stroke.color}`;
    text.style.paintOrder = 'stroke fill';
  }
  if (textStyle.dropShadow) {
    const shadow = textStyle.dropShadow;
    text.style.textShadow = `${shadow.x ?? 0}px ${shadow.y ?? 0}px ${shadow.blur ?? 0}px ${shadow.color}`;
  }
  text.textContent = transformTextCase(
    textStyle.content ?? fallbackText,
    textStyle.textCase,
  );
  return text;
}

function rewardDefaultText(rewardType, textKey) {
  return textKey === 'subtitle'
    ? 'Reward details'
    : rewardType.replace(/[-_]/g, ' ').toUpperCase();
}

function svgTextAnchor(value) {
  if (value === 'LEFT') return 'start';
  if (value === 'RIGHT') return 'end';
  return 'middle';
}

function svgDominantBaseline(value) {
  if (value === 'TOP') return 'hanging';
  if (value === 'BOTTOM') return 'text-after-edge';
  return 'central';
}

function appendSvgTextLines(textNode, value, x, lineHeight, verticalAlignment) {
  const lines = String(value).split('\n');
  if (lines.length === 1) {
    textNode.textContent = lines[0];
    return;
  }
  const firstOffset = verticalAlignment === 'BOTTOM'
    ? -(lines.length - 1) * lineHeight
    : verticalAlignment === 'CENTER'
      ? -((lines.length - 1) * lineHeight) / 2
      : 0;
  lines.forEach((line, index) => {
    const tspan = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
    tspan.setAttribute('x', String(x));
    tspan.setAttribute('dy', String(index === 0 ? firstOffset : lineHeight));
    tspan.textContent = line;
    textNode.appendChild(tspan);
  });
}

function buildRewardTemplateSvg(template, rewardType, configuredTexts, index) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const width = template.templateSize?.w ?? 1;
  const height = template.templateSize?.h ?? 1;
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  svg.style.overflow = 'visible';

  const defs = document.createElementNS(ns, 'defs');
  let hasDefs = false;
  Object.entries(template.texts ?? {}).forEach(([textKey, textStyle]) => {
    if (textStyle.fill?.type !== 'gradient' || !textStyle.fill.gradient) return;
    hasDefs = true;
    const gradient = document.createElementNS(ns, 'linearGradient');
    const gradientId = `reward-${index}-${textKey}-gradient`;
    gradient.id = gradientId;
    const angle = ((textStyle.fill.gradient.rotation ?? 0) * Math.PI) / 180;
    gradient.setAttribute('x1', `${50 - Math.cos(angle) * 50}%`);
    gradient.setAttribute('y1', `${50 - Math.sin(angle) * 50}%`);
    gradient.setAttribute('x2', `${50 + Math.cos(angle) * 50}%`);
    gradient.setAttribute('y2', `${50 + Math.sin(angle) * 50}%`);
    (textStyle.fill.gradient.stops ?? []).forEach(stop => {
      const stopEl = document.createElementNS(ns, 'stop');
      stopEl.setAttribute('offset', `${stop.position * 100}%`);
      stopEl.setAttribute('stop-color', colorToCSS(stop.color));
      gradient.appendChild(stopEl);
    });
    defs.appendChild(gradient);
  });
  if (hasDefs) svg.appendChild(defs);

  const icon = document.createElementNS(ns, 'image');
  const iconSrc = resolveImg(template.icon);
  const iconPosition = template.iconPosition ?? { x: 0, y: 0 };
  const iconSize = template.iconSize ?? { w: 0, h: 0 };
  icon.setAttribute('href', iconSrc ?? '');
  icon.setAttribute('x', String(iconPosition.x - iconSize.w / 2));
  icon.setAttribute('y', String(iconPosition.y - iconSize.h / 2));
  icon.setAttribute('width', String(iconSize.w));
  icon.setAttribute('height', String(iconSize.h));
  icon.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.appendChild(icon);

  Object.entries(template.texts ?? {}).forEach(([textKey, textStyle]) => {
    const text = document.createElementNS(ns, 'text');
    const x = textStyle.position?.x ?? 0;
    const y = textStyle.position?.y ?? 0;
    const fontSize = textStyle.fontSize ?? 14;
    const fill = textStyle.fill;
    const gradientId = `reward-${index}-${textKey}-gradient`;
    text.setAttribute('x', String(x));
    text.setAttribute('y', String(y));
    text.setAttribute('text-anchor', svgTextAnchor(textStyle.textAlignHorizontal));
    text.setAttribute('dominant-baseline', svgDominantBaseline(textStyle.textAlignVertical));
    text.setAttribute('font-size', String(fontSize));
    text.setAttribute('font-weight', String(textStyle.fontWeight ?? 400));
    text.setAttribute('font-family', textStyle.fontFamily ?? 'sans-serif');
    if (textStyle.letterSpacingPx != null) {
      text.setAttribute('letter-spacing', String(textStyle.letterSpacingPx));
    }
    text.setAttribute(
      'fill',
      fill?.type === 'gradient' ? `url(#${gradientId})` : colorToCSS(fill?.color) || '#fff',
    );
    if (textStyle.stroke?.color) {
      text.setAttribute('stroke', textStyle.stroke.color);
      text.setAttribute('stroke-width', String(textStyle.stroke.width ?? 1));
      text.style.paintOrder = 'stroke fill';
    }
    const value = transformTextCase(
      configuredTexts[textKey] ?? textStyle.content ?? rewardDefaultText(rewardType, textKey),
      textStyle.textCase,
    );
    appendSvgTextLines(
      text,
      value,
      x,
      textStyle.lineHeightPx ?? fontSize * 1.1,
      textStyle.textAlignVertical,
    );
    svg.appendChild(text);
  });

  return svg;
}

function renderQuestCard() {
  if (!json.questCard) return;
  const s      = previewState.questCardState;     // 'quest' | 'claim' | 'claimed' | 'timesup'
  const srcMap = {
    quest: json.questCard.questImg,
    claim: json.questCard.claimImg,
    claimed: json.questCard.claimedImg,
    timesup: json.questCard.timesupImg,
  };
  const src    = resolveImg(srcMap[s]) ?? resolveImg(json.questCard.questImg);
  const bounds = json.questCard.stateBounds?.[s] ?? json.questCard.stateBounds?.quest;
  if (src && bounds) append(imgEl(src, bounds, 1020));
}

function renderQuests() {
  const list = json.quests ?? json.collectables ?? [];
  const s    = previewState.questState;           // 'locked'|'active'|'unclaimed'|'completed'
  list.forEach((q, i) => {
    const srcMap = {
      locked:    q.lockedImg,
      active:    q.activeImg,
      unclaimed: q.unclaimedImg,
      completed: q.completedImg,
    };
    const src    = resolveImg(srcMap[s]) ?? resolveImg(q.activeImg);
    const bounds = q.stateBounds?.[s] ?? q.stateBounds?.active;
    if (!src || !bounds) return;

    const quest = imgEl(src, bounds, 1000 + i, 'quest-motion-target');
    if (!quest) return;

    const visual = quest.querySelector('img');
    visual.className = 'quest-visual';
    const isCurrent = i === 0;

    if (s === 'active' && isCurrent) {
      applyQuestMotion(visual, 'active');
      visual.classList.add('quest-visual--pulse');
    } else if (s === 'unclaimed' && isCurrent) {
      applyQuestMotion(visual, 'unclaimed');
      visual.classList.add('quest-visual--shimmer-base');
      const shimmer = visual.cloneNode();
      shimmer.className = 'quest-visual quest-visual--shimmer';
      quest.appendChild(shimmer);
    } else if (s === 'locked') {
      applyQuestMotion(visual, 'lockedInteraction');
      quest.classList.add('quest-motion-target--locked');
      quest.addEventListener('click', () => replayLockedQuestMotion(visual));
    }

    frame.appendChild(quest);
  });
}

function getQuestMotion(name) {
  return json.motion?.questVisuals?.[name] ?? DEFAULT_QUEST_MOTION[name];
}

function applyQuestMotion(visual, name) {
  const motion = getQuestMotion(name);
  if (!motion) return;
  visual.style.setProperty('--quest-motion-duration', `${motion.durationMs}ms`);
  visual.style.setProperty('--quest-motion-easing', motion.easing);
  if (motion.scale != null) {
    visual.style.setProperty('--quest-pulse-scale', motion.scale);
  }
  if (motion.rotationDegrees != null) {
    visual.style.setProperty('--quest-swing-degrees', `${motion.rotationDegrees}deg`);
    visual.style.setProperty('--quest-swing-degrees-negative', `${motion.rotationDegrees * -0.8}deg`);
    visual.style.setProperty('--quest-swing-degrees-rebound', `${motion.rotationDegrees * 0.4}deg`);
  }
  if (motion.repeatDelayMs != null) {
    visual.style.setProperty('--quest-motion-delay', `${motion.repeatDelayMs}ms`);
  }
}

function replayLockedQuestMotion(visual) {
  visual.classList.remove('quest-visual--swing');
  void visual.offsetWidth;
  visual.classList.add('quest-visual--swing');
}

function renderButton(block, label, zIndex) {
  if (!block) return;
  const s = previewState.buttonState; // 'default'|'disabled'|'hover'|'active'

  // Current contract: draw the CTA from JSON frame/text styles.
  const style = block.stateStyles?.[s] ?? block.stateStyles?.default;
  if (style && block.position && style.frame?.dimensions) {
    const frameStyle = style.frame;
    const textStyle = style.text ?? {};
    const el = document.createElement('div');
    el.className = `el btn-${label}`;
    placeCenter(el, {
      x: block.position.x,
      y: block.position.y,
      width: frameStyle.dimensions.width,
      height: frameStyle.dimensions.height,
    }, zIndex);
    el.style.boxSizing = 'border-box';
    el.style.display = 'flex';
    el.style.overflow = 'hidden';
    el.style.borderRadius = `${frameStyle.borderRadius ?? 0}px`;
    applyFill(el, frameStyle.backgroundFill);
    if (frameStyle.stroke?.color) {
      el.style.border = `${frameStyle.stroke.width ?? 1}px solid ${frameStyle.stroke.color}`;
    }
    if (frameStyle.dropShadows?.length) {
      el.style.boxShadow = frameStyle.dropShadows
        .map(shadow =>
          `${shadow.x ?? 0}px ${shadow.y ?? 0}px ${shadow.blur ?? 0}px ${shadow.spread ?? 0}px ${shadow.color}`
        )
        .join(', ');
    }
    const horizontal = frameStyle.isAutolayout
      ? frameStyle.primaryAxisAlignItems
      : textStyle.textAlignHorizontal;
    const vertical = frameStyle.isAutolayout
      ? frameStyle.counterAxisAlignItems
      : textStyle.textAlignVertical;
    el.style.flexDirection = frameStyle.layoutMode === 'VERTICAL' ? 'column' : 'row';
    el.style.justifyContent = {
      MIN: 'flex-start',
      CENTER: 'center',
      MAX: 'flex-end',
      SPACE_BETWEEN: 'space-between',
    }[horizontal] ?? 'center';
    el.style.alignItems = { MIN: 'flex-start', CENTER: 'center', MAX: 'flex-end', BASELINE: 'baseline' }[vertical] ?? 'center';
    if (frameStyle.isAutolayout) {
      el.style.padding = `${frameStyle.padding?.vertical ?? 0}px ${frameStyle.padding?.horizontal ?? 0}px`;
    }
    el.style.fontFamily = textStyle.fontFamily ? `"${textStyle.fontFamily}", sans-serif` : 'sans-serif';
    el.style.fontSize = `${textStyle.fontSize ?? 16}px`;
    el.style.fontWeight = `${textStyle.fontWeight ?? 500}`;
    el.style.letterSpacing = `${textStyle.letterSpacingPx ?? 0}px`;
    el.style.lineHeight = `${textStyle.lineHeightPx ?? (textStyle.fontSize ?? 16) * 1.2}px`;
    el.style.color = textStyle.color ?? '#ffffff';
    el.textContent = {
      'button-primary': 'Primary',
      'button-claim': 'Claim',
      'button-close': 'Close',
    }[label] ?? 'Button';
    frame.appendChild(el);
    return;
  }

  // Legacy compatibility: older pilot ZIPs stored per-state CTA images.
  const imgKey = { default: 'defaultImg', disabled: 'disabledImg', hover: 'hoverImg', active: 'activeImg' }[s];
  const src    = resolveImg(block[imgKey]) ?? resolveImg(block.defaultImg);
  const bounds = block.stateBounds?.[s] ?? block.stateBounds?.default;
  if (src && bounds) append(imgEl(src, bounds, zIndex, `btn-${label}`));
}

function renderProgressBg() {
  const bg = json.progressBg;
  if (!bg) return;
  const bounds = extractBounds(bg);
  if (!bounds) return;
  const el = document.createElement('div');
  el.className = 'el progress-bg-el';
  placeCenter(el, bounds, 1065);
  applyRectStyle(el, bg);
  frame.appendChild(el);
}

function renderProgressFill() {
  const fill = json.progressFill;
  if (!fill) return;
  const bounds = extractBounds(fill);
  if (!bounds) return;

  // Guard: if the exported element is tiny (designer dropped it at default size
  // without resizing), show a placeholder so it's at least visible in the preview.
  const isTiny = bounds.width < 20 || bounds.height < 4;

  const el = document.createElement('div');
  el.className = 'el progress-fill-el';

  if (isTiny) {
    // Fallback: render a 200×8px green bar at the progressBg position (or progressText position)
    const bgBounds = extractBounds(json.progressBg) ?? bounds;
    const fallback = { x: bgBounds.x, y: bgBounds.y, width: 200, height: 8 };
    const pct = previewState.progress / 100;
    placeCenter(el, { ...fallback, width: fallback.width * pct }, 1066);
    el.style.left = `${fallback.x - fallback.width / 2}px`;
    el.style.background = '#00e956';
    el.style.borderRadius = '100px';
    frame.appendChild(el);
    return;
  }

  const pct = previewState.progress / 100;
  placeCenter(el, { ...bounds, width: bounds.width * pct }, 1066);
  el.style.left = `${bounds.x - bounds.width / 2}px`;  // pin to left edge
  applyRectStyle(el, fill);
  frame.appendChild(el);
}

function renderProgressText() {
  const t = json.progressText;
  if (!t) return;
  const bounds = extractBounds(t);
  if (!bounds) return;
  append(buildTextEl(t, `${previewState.progress}%`, bounds, 1067));
}

function renderQuestTitle() {
  const t = json.questTitle;
  if (!t) return;
  const bounds = extractBounds(t);
  if (!bounds) return;
  append(buildTextEl(t, 'Quest Title', bounds, 1070));
}

function renderQuestDescription() {
  const t = json.questDescription;
  if (!t) return;
  const bounds = extractBounds(t);
  if (!bounds) return;
  append(buildTextEl(t, 'Quest description goes here.', bounds, 1071));
}

function renderTimer() {
  const timer = json.timer;
  if (!timer) return;
  const pos  = timer.position ?? {};
  const dims = timer.dimensions ?? {};
  if (!pos.x || !dims.width) return;
  const bounds = { x: pos.x, y: pos.y, width: dims.width, height: dims.height };
  const el = document.createElement('div');
  el.className = 'el';
  placeCenter(el, bounds, 1090);
  if (dims.width) el.style.width  = `${dims.width}px`;
  if (dims.height) el.style.height = `${dims.height}px`;
  if (timer.borderRadius) el.style.borderRadius = `${timer.borderRadius}px`;
  applyFill(el, timer.backgroundFill);
  if (timer.textStyle) applyTextStyle(el, { textStyle: timer.textStyle });
  el.textContent = '00:00';
  el.style.display = 'flex';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  frame.appendChild(el);
}

// ── Style utilities ───────────────────────────────────────────────────────────

function extractBounds(el) {
  if (!el) return null;
  // TEXT elements: { position: {x,y}, dimensions: {width,height} }
  if (el.position && el.dimensions) {
    return { x: el.position.x, y: el.position.y, width: el.dimensions.width, height: el.dimensions.height };
  }
  // Fallback if bounds are flat
  if (el.x != null && el.width != null) return el;
  return null;
}

/**
 * Convert any color value to a CSS color string.
 * Handles both hex strings ("#rrggbb") and RGBA objects {r,g,b,a} (0–1 range)
 * as exported by the plugin's raw passthrough elements (TEXT, RECTANGLE).
 */
function colorToCSS(color) {
  if (!color) return 'transparent';
  if (typeof color === 'string') return color;
  const r = Math.round((color.r ?? 0) * 255);
  const g = Math.round((color.g ?? 0) * 255);
  const b = Math.round((color.b ?? 0) * 255);
  const a = typeof color.a === 'number' ? color.a : 1;
  return `rgba(${r},${g},${b},${a})`;
}

function applyFill(el, fill) {
  if (!fill) return;
  if (fill.type === 'solid') {
    el.style.background = colorToCSS(fill.color);
  } else if (fill.type === 'gradient' && fill.gradient?.stops?.length) {
    const stops = fill.gradient.stops
      .map(s => `${colorToCSS(s.color)} ${(s.position * 100).toFixed(1)}%`)
      .join(', ');
    const rot = fill.gradient.rotation ?? 90;
    el.style.background = `linear-gradient(${rot}deg, ${stops})`;
  }
}

function applyRectStyle(el, rect) {
  applyFill(el, rect.backgroundFill ?? rect.fill);
  // Only override border-radius when Figma explicitly sets one (> 0).
  // Progress bar elements get their pill shape from the CSS class (border-radius: 100px);
  // a borderRadius: 0 from JSON (Figma's parent-clip pattern) must not override that.
  if (rect.borderRadius != null && rect.borderRadius > 0) {
    el.style.borderRadius = `${rect.borderRadius}px`;
  }
  if (rect.stroke?.color) {
    el.style.outline = `${rect.stroke.width ?? 1}px solid ${rect.stroke.color}`;
  }
}

/**
 * Apply text styling from a TEXT element (raw IconTextStyleEntry) or a
 * converted timer-style element (ExportFrameInfo.textStyle).
 *
 * TEXT elements use: ts.fill {type,color/gradient}, ts.stroke, ts.dropShadow,
 *                    ts.fontFamily, ts.letterSpacingPx, ts.fontSize, ts.fontWeight
 * Timer elements use: ts.color (hex string), ts.fontSize, ts.fontWeight, etc.
 */
function applyTextStyle(el, data) {
  const ts = data.textStyle ?? data;
  if (!ts) return;

  if (ts.fontSize)   el.style.fontSize   = `${ts.fontSize}px`;
  if (ts.fontWeight) el.style.fontWeight = `${ts.fontWeight}`;
  if (ts.fontFamily) el.style.fontFamily = `"${ts.fontFamily}", sans-serif`;
  if (ts.letterSpacingPx != null) el.style.letterSpacing = `${ts.letterSpacingPx}px`;
  if (ts.textAlignHorizontal) el.style.textAlign = ts.textAlignHorizontal.toLowerCase();
  if (ts.textCase === 'UPPER') el.style.textTransform = 'uppercase';
  else if (ts.textCase === 'LOWER') el.style.textTransform = 'lowercase';
  else if (ts.textCase === 'TITLE') el.style.textTransform = 'capitalize';
  el.style.lineHeight = '1.2';
  el.style.overflow = 'hidden';

  // ── Fill ──────────────────────────────────────────────────────────────────
  const fill = ts.fill;
  if (fill?.type === 'gradient' && fill.gradient?.stops?.length) {
    // Gradient text via background-clip trick
    const stops = fill.gradient.stops
      .map(s => `${colorToCSS(s.color)} ${(s.position * 100).toFixed(1)}%`)
      .join(', ');
    const rot = fill.gradient.rotation ?? 180;
    el.style.background = `linear-gradient(${rot}deg, ${stops})`;
    el.style.webkitBackgroundClip = 'text';
    el.style.backgroundClip = 'text';
    el.style.webkitTextFillColor = 'transparent';
    el.style.color = 'transparent';
  } else if (fill?.type === 'solid') {
    el.style.color = colorToCSS(fill.color);
  } else if (ts.color) {
    // Timer-style data: color already converted to hex by convertFrameForExport
    el.style.color = ts.color;
  }

  // ── Drop shadow → text-shadow ─────────────────────────────────────────────
  if (ts.dropShadow) {
    const ds = ts.dropShadow;
    el.style.textShadow = `${ds.x ?? 0}px ${ds.y ?? 0}px ${ds.blur ?? 0}px ${ds.color}`;
  }

  // ── Stroke → outer stroke via paint-order ────────────────────────────────
  // gradient fills: skip here — handled via SVG in buildSVGTextEl instead.
  if (ts.stroke?.color && fill?.type !== 'gradient') {
    el.style.webkitTextStroke = `${ts.stroke.width ?? 1}px ${ts.stroke.color}`;
    el.style.paintOrder = 'stroke fill';
  }
}

// ── SVG text builder (gradient fill + stroke) ─────────────────────────────────

/**
 * Build a positioned text element.
 * When the element has both a gradient fill AND a stroke, uses an SVG <text>
 * which supports gradient + paint-order natively (no background-clip conflict).
 * Otherwise falls back to a styled <div>.
 */
function buildTextEl(data, textContent, bounds, zIndex) {
  const ts = data.textStyle ?? data;
  const fill = ts.fill;
  // SVG renders Figma gradients directly inside the glyph. The CSS
  // background-clip fallback makes small gradient text with shadows appear
  // muddy because the glyph itself remains transparent.
  if (fill?.type === 'gradient' || ts.stroke?.color) {
    return buildSVGTextEl(ts, fill, textContent, bounds, zIndex);
  }
  const el = document.createElement('div');
  el.className = 'el text-el';
  placeCenter(el, bounds, zIndex);
  applyTextStyle(el, data);
  el.textContent = transformTextCase(textContent, ts.textCase);
  return el;
}

function buildSVGTextEl(ts, fill, textContent, bounds, zIndex) {
  const container = document.createElement('div');
  container.className = 'el text-el';
  placeCenter(container, bounds, zIndex);

  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', bounds.width);
  svg.setAttribute('height', bounds.height);
  svg.style.overflow = 'visible';
  svg.style.display = 'block';

  let svgFill = 'currentColor';
  if (fill?.type === 'gradient' && fill.gradient?.stops?.length) {
    const defs = document.createElementNS(ns, 'defs');
    const gradId = `tg-${Math.random().toString(36).slice(2)}`;
    const grad = document.createElementNS(ns, 'linearGradient');
    grad.id = gradId;
    grad.setAttribute('gradientUnits', 'objectBoundingBox');

    // Convert Figma rotation to SVG gradient vector (Figma 180° = top-to-bottom)
    const rot = fill.gradient.rotation ?? 180;
    const rad = (rot - 90) * Math.PI / 180;
    grad.setAttribute('x1', (0.5 - 0.5 * Math.cos(rad)).toFixed(4));
    grad.setAttribute('y1', (0.5 - 0.5 * Math.sin(rad)).toFixed(4));
    grad.setAttribute('x2', (0.5 + 0.5 * Math.cos(rad)).toFixed(4));
    grad.setAttribute('y2', (0.5 + 0.5 * Math.sin(rad)).toFixed(4));

    fill.gradient.stops.forEach(stop => {
      const s = document.createElementNS(ns, 'stop');
      s.setAttribute('offset', `${(stop.position * 100).toFixed(1)}%`);
      s.setAttribute('stop-color', colorToCSS(stop.color));
      grad.appendChild(s);
    });
    defs.appendChild(grad);
    svg.appendChild(defs);
    svgFill = `url(#${gradId})`;
  } else if (fill?.type === 'solid') {
    svgFill = colorToCSS(fill.color);
  } else if (ts.color) {
    svgFill = colorToCSS(ts.color);
  }

  // ── Text element ───────────────────────────────────────────────────────
  const textEl = document.createElementNS(ns, 'text');

  const align = (ts.textAlignHorizontal ?? 'CENTER').toUpperCase();
  const anchorMap = { LEFT: 'start', CENTER: 'middle', RIGHT: 'end' };
  const xMap = { LEFT: 0, CENTER: bounds.width / 2, RIGHT: bounds.width };
  textEl.setAttribute('x', xMap[align] ?? bounds.width / 2);
  textEl.setAttribute('y', bounds.height / 2);
  textEl.setAttribute('text-anchor', anchorMap[align] ?? 'middle');
  textEl.setAttribute('dominant-baseline', 'middle');

  if (ts.fontSize)       textEl.setAttribute('font-size',   `${ts.fontSize}px`);
  if (ts.fontWeight)     textEl.setAttribute('font-weight', ts.fontWeight);
  if (ts.fontFamily)     textEl.setAttribute('font-family', `"${ts.fontFamily}", sans-serif`);
  if (ts.letterSpacingPx) textEl.setAttribute('letter-spacing', `${ts.letterSpacingPx}px`);
  textEl.setAttribute('fill', svgFill);

  // SVG strokes are centered. For Figma OUTSIDE alignment, double the stroke
  // and paint the fill last so it hides the inner half. A 1px Figma outside
  // stroke therefore remains a full 1px outside the glyph, not 0.5px.
  if (ts.stroke?.color) {
    const alignment = ts.stroke.alignment ?? 'OUTSIDE';
    const width = ts.stroke.width ?? 1;
    textEl.setAttribute('stroke', ts.stroke.color);
    textEl.setAttribute('stroke-width', alignment === 'OUTSIDE' ? width * 2 : width);
    textEl.setAttribute('paint-order', alignment === 'OUTSIDE' ? 'stroke fill' : 'fill stroke');
  }

  if (ts.dropShadow) {
    const ds = ts.dropShadow;
    container.style.filter =
      `drop-shadow(${ds.x ?? 0}px ${ds.y ?? 0}px ${ds.blur ?? 0}px ${ds.color})`;
  }

  textEl.textContent = transformTextCase(textContent, ts.textCase);
  svg.appendChild(textEl);
  container.appendChild(svg);
  return container;
}

function transformTextCase(value, textCase) {
  if (textCase === 'UPPER') return value.toUpperCase();
  if (textCase === 'LOWER') return value.toLowerCase();
  if (textCase === 'TITLE') {
    return value.replace(/\b\w/g, character => character.toUpperCase());
  }
  return value;
}

// ── Event wiring ──────────────────────────────────────────────────────────────

[zipInput, zipInput2].forEach(inp => {
  inp.addEventListener('change', e => {
    const file = e.target.files?.[0];
    if (file) loadZip(file);
    e.target.value = '';
  });
});

// Chip state selectors
document.querySelectorAll('.chips').forEach(group => {
  group.addEventListener('click', e => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    const key = group.dataset.group;
    if (!key) return;
    group.querySelectorAll('.chip').forEach(c => c.classList.remove('active'));
    chip.classList.add('active');
    previewState[key] = chip.dataset.value;
    render();
  });
});

// Progress slider
progressSlider.addEventListener('input', () => {
  previewState.progress = Number(progressSlider.value);
  progressVal.textContent = `${previewState.progress}%`;
  render();
});

// Re-render on resize
window.addEventListener('resize', () => { if (json) render(); });
