'use strict';
const ansi =
  'black red green yellow blue magenta cyan white brightBlack brightRed brightGreen brightYellow brightBlue brightMagenta brightCyan brightWhite'.split(
    ' ',
  );
const dark =
  '343947 ff7885 77dca4 f6ce77 82b1ff c8a0ff 70d6e7 d2d8e6 778198 ff98a2 a2eaba ffdf9b a5c8ff dab8ff 8ce9f9 f7f8ff';
const light =
  '30374a b12d49 05734c 976000 325acd 9234b3 08758a c9cedb 667089 c82e50 008355 9b6200 2d55ca a03ec1 087281 e4e9f2';
function defaults() {
  const font = fonts[0];
  function preset(id, name, bg, fg, accent, colors = dark) {
    return {
      id,
      name,
      bg: '#' + bg,
      fg: '#' + fg,
      accent: '#' + accent,
      cursor: '#' + accent,
      font,
      size: 14,
      line: 1.21,
      spacing: 0,
      weight: 400,
      smoothing: 'auto',
      shape: 'block',
      blink: true,
      colors: colors.split(' ').map((c) => '#' + c),
    };
  }
  return {
    default: 'slate',
    profiles: [
      preset('slate', 'Default', '13151d', 'e2e6f2', 'b3a1ff'),
      preset('work', 'Work', '0b2021', 'd9f4ef', '5ee0b5'),
      preset('servers', 'Servers', '231914', 'ffe7d8', 'ffad61'),
      preset('ocean', 'Ocean', '0b192e', 'd4e9ff', '6db8ff'),
      preset('paper', 'Paper', 'faf8f3', '27314b', '3857bd', light),
    ],
  };
}
function profileFont(name) {
  return fonts.includes(name) ? name : fonts[0];
}
function terminalOptions() {
  const p = profile;
  const theme = {
    background: p.bg,
    foreground: p.fg,
    cursor: p.cursor,
    cursorAccent: p.bg,
    selectionBackground: p.accent + '50',
  };
  ansi.forEach((k, i) => (theme[k] = p.colors[i]));
  return {
    theme,
    fontFamily: PrismFont.family(profileFont(p.font)),
    fontSize: Math.max(8, Math.min(60, p.size + zoom)),
    lineHeight: p.line,
    letterSpacing: p.spacing ?? 0,
    fontWeight: p.weight ?? 400,
    fontWeightBold: Math.max(700, p.weight ?? 400),
    cursorStyle: p.shape,
    cursorBlink: p.blink,
  };
}
function applyTheme() {
  const style = document.documentElement.style;
  for (const k of ['bg', 'fg', 'accent']) style.setProperty('--' + k, profile[k]);
  style.colorScheme = luminance(profile.bg) >= 0.179 ? 'light' : 'dark';
  paintBackground($('backdrop'), profile);
  const appearance = terminalOptions();
  $('screen').style.webkitFontSmoothing = profile.smoothing || 'auto';
  term.options = appearance;
  remote?.appearance(appearance);
  sendWindowFrame({ type: 'appearance', appearance: remoteAppearance(appearance) });
  requestAnimationFrame(fit);
}
const typeFields = {
  font: 'Font family',
  size: 'Size',
  weight: 'Weight',
  line: 'Line height',
  spacing: 'Letter spacing',
  smoothing: 'Smoothing',
};
function typeStyle(p) {
  return {
    fontFamily: PrismFont.family(profileFont(p.font)),
    fontSize: p.size + 'px',
    lineHeight: p.line,
    letterSpacing: p.spacing + 'px',
    fontWeight: p.weight,
    webkitFontSmoothing: p.smoothing,
  };
}
// Keep the editor mounted so Cancel and Escape preserve all unsaved edits.
function typeDialog(heading, body) {
  const dialog = document.createElement('dialog');
  dialog.className = 'card type-dialog';
  dialog.setAttribute('aria-label', heading);
  dialog.innerHTML =
    '<div class="row"><h2 class="grow">' +
    esc(heading) +
    '</h2><button aria-label="Close">' +
    icon('close') +
    '</button></div>' +
    body;
  panel.append(dialog);
  dialog.querySelector('button').onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
  return dialog;
}
function browseFonts(p, choose) {
  const dialog = typeDialog(
    'Choose a terminal font',
    '<input type="search" id="filterFonts" placeholder="Search tested fonts" aria-label="Search tested fonts" autocomplete="off"><div id="fontList"></div>',
  );
  const filter = $('filterFonts'),
    list = $('fontList');
  function refresh() {
    list.replaceChildren();
    const query = filter.value.trim().toLowerCase();
    for (const family of fonts) {
      if (!family.toLowerCase().includes(query)) continue;
      const button = document.createElement('button');
      button.className = 'font-choice';
      button.setAttribute('aria-pressed', String(p.font === family));
      button.innerHTML =
        '<span class="cut">' +
        esc(family) +
        '</span><span class="cut">0123456789  0O 1Il  {} $</span>';
      Object.assign(
        button.lastElementChild.style,
        typeStyle({ ...p, font: family, size: Math.min(22, p.size) }),
      );
      button.onclick = () => {
        choose(family);
        dialog.close();
      };
      list.append(button);
    }
    if (!list.children.length) list.textContent = 'No matching fonts';
    list.scrollTop = 0;
  }
  filter.oninput = refresh;
  dialog.onkeydown = (e) => {
    if (e.key === 'Enter' && e.target === filter) {
      e.preventDefault();
      list.querySelector('button')?.click();
    }
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    const next =
      e.key === 'ArrowDown'
        ? e.target === filter
          ? list.querySelector('button')
          : e.target.nextElementSibling
        : e.target === filter
          ? null
          : e.target.previousElementSibling || filter;
    next?.focus();
  };
  refresh();
  filter.focus();
  list.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'center' });
}
function copyTypography(profiles, source, keys) {
  for (const p of profiles)
    for (const key of keys) if (Object.hasOwn(typeFields, key)) p[key] = source[key];
}
function confirmTypography(profiles, p, changed) {
  const dialog = typeDialog(
    'Apply to all ' + profiles.length + ' profiles?',
    '<p>Copy the selected settings from <strong>' +
      esc(p.name) +
      '</strong> to every profile. Colors and cursors will stay as they are.</p>' +
      Object.entries(typeFields)
        .map(
          ([key, label]) =>
            '<label class="row"><input type="checkbox" value="' +
            key +
            '" ' +
            (!changed.size || changed.has(key) ? 'checked' : '') +
            '>' +
            label +
            '<span class="grow"></span><span class="cut">' +
            esc(String(p[key])) +
            '</span></label>',
        )
        .join('') +
      '<p>Save changes in Profiles to update open terminals.</p><footer><button id="typeCancel">Cancel</button><button class="primary" id="typeApply">Apply to all</button></footer>',
  );
  $('typeCancel').onclick = () => dialog.close();
  const keys = () => Array.from(dialog.querySelectorAll('input:checked'), (input) => input.value);
  dialog.onchange = () => {
    $('typeApply').disabled = !keys().length;
  };
  $('typeApply').onclick = () => {
    copyTypography(profiles, p, keys());
    dialog.close();
    toast('Typography copied to all profiles. Save changes to finish.');
  };
}
function editor(key) {
  const draft = structuredClone(config);
  const uploads = {};
  const changed = new Map();
  for (const p of draft.profiles) {
    // Leave saved settings untouched until the user saves the draft.
    p.font = profileFont(p.font);
    p.spacing ??= 0;
    p.weight ??= 400;
    p.smoothing ??= 'auto';
  }
  let selected = key;
  function render() {
    const p = draft.profiles.find((p) => p.id === selected) || draft.profiles[0];
    const count = Object.values(state.tabs).filter((t) => t.profile === p.id).length;
    show(
      '<div class="row heading"><h2 class="grow">Profiles</h2><small>' +
        count +
        ' active ' +
        (count === 1 ? 'session' : 'sessions') +
        '</small></div>' +
        '<div class="grid"><aside>' +
        draft.profiles
          .map(
            (x) =>
              '<button class="item ' +
              (x === p ? 'chosen' : '') +
              '">' +
              dot(x) +
              '<span class="cut">' +
              esc(x.name) +
              '</span>' +
              (draft.default === x.id
                ? '<kbd title="Default profile">' + icon('star') + '</kbd>'
                : '') +
              '</button>',
          )
          .join('') +
        '<hr><button id="create" class="item">' +
        icon('plus') +
        ' New profile</button><button id="clone" class="item">' +
        icon('copy') +
        ' Clone profile</button></aside>' +
        '<div class="fields"><div class="row"><label class="grow">Profile name<input maxlength="38" id="pname" value="' +
        esc(p.name) +
        '"></label><label style="padding-top:18px"><input id="default" type="checkbox" ' +
        (p.id === draft.default ? 'checked disabled' : '') +
        '> Default</label></div>' +
        '<div class="sample"><div id="sampleBackground" class="backdrop"></div><div class="preview" id="preview"></div></div>' +
        '<div class="theme-controls"><div class="row"><strong class="grow">Colors</strong>' +
        '<label><input type="checkbox" id="matchColors" ' + (p.matchColors === false ? '' : 'checked') +
        '> Match colors to background</label></div>' +
        '<div class="seeds">' +
        Object.entries(themeSeeds).map(([name, bg]) =>
          '<button type="button" title="' + name + '" aria-label="' + name + '" data-seed="' +
          bg + '" style="--seed:' + bg + ';--ink:' + matchedColors(bg).accent + '"></button>'
        ).join('') + '</div>' +
        '<div class="colors">' +
        [
          ['bg', 'Background'],
          ['fg', 'Text'],
          ['accent', 'Accent'],
          ['cursor', 'Cursor'],
        ]
          .map(
            ([k, label]) =>
              '<label>' +
              label +
              '<input type="color" data-color="' +
              k +
              '" value="' +
              esc(p[k]) +
              '"></label>',
          )
          .join('') +
        '</div></div>' +
        '<div class="theme-controls"><div class="row"><strong class="grow">Wallpaper</strong>' +
        '<button class="secondary" id="chooseImage">Choose image…</button>' +
        '<button id="clearImage">Remove</button></div>' +
        '<div id="imageControls" class="theme-controls">' +
        '<div class="overlay-colors"><label for="overlayColor">Overlay color</label>' +
        '<input type="color" id="overlayColor" title="Custom overlay color">' +
        Object.entries(overlaySwatches).map(([name, color]) =>
          '<button title="' + name + '" aria-label="' + name + ' overlay" data-overlay="' +
          color + '" style="--swatch:' + color + '"></button>'
        ).join('') + '</div>' +
        '<label class="row">Overlay strength<input id="overlayStrength" class="grow" type="range" min="0" max="100" value="' +
        (p.overlayStrength ?? 0) + '"><output id="overlayValue"></output></label>' +
        '<label class="row" id="lightRow">Image brightness<input id="brightness" class="grow" type="range" min="0" max="150" value="' +
        (p.brightness ?? 35) + '"><output id="lightValue"></output></label></div>' +
        (platform === 'windows' ? '' :
          '<label class="row">Background opacity<input id="opacity" class="grow" type="range" min="0" max="100" value="' +
          (p.opacity ?? 100) + '"><output id="opacityValue"></output></label>') +
        '</div>' +
        '<div class="row"><label class="grow">Font family<input id="font" readonly value="' +
        esc(p.font) +
        '" autocomplete="off"></label>' +
        '<button class="secondary" id="browseFonts">Browse fonts ' +
        icon('down') +
        '</button></div>' +
        '<div class="type-grid">' +
        [
          ['size', 'Size (px)', 8, 48, 1],
          ['line', 'Line height', 1, 2, 0.01],
          ['spacing', 'Spacing (px)', -1, 8, 1],
        ]
          .map(
            ([field, label, min, max, step]) =>
              '<label>' +
              label +
              '<input type="number" min="' +
              min +
              '" max="' +
              max +
              '" step="' +
              step +
              '" id="' +
              field +
              '" value="' +
              p[field] +
              '"></label>',
          )
          .join('') +
        '</div>' +
        '<div class="row"><label class="grow">Weight<select id="weight"><option value="300">Light</option><option value="400">Regular</option><option value="500">Medium</option><option value="600">Semibold</option><option value="700">Bold</option></select></label>' +
        '<label class="grow">Font smoothing<select id="smoothing"><option value="auto">System default</option><option value="antialiased">Grayscale</option><option value="none">Off</option></select></label></div>' +
        '<div class="row type-actions"><span class="hint grow">Smoothing depends on your system and display.</span><button id="allFonts" class="secondary" ' +
        (draft.profiles.length < 2 ? 'disabled' : '') +
        '>Apply to all profiles…</button></div>' +
        '<div class="row"><label class="grow">Cursor shape<select id="shape"><option value="block">Block</option><option value="bar">Bar</option><option value="underline">Underline</option></select></label><label style="padding-top:18px"><input type="checkbox" id="blink" ' +
        (p.blink ? 'checked' : '') +
        '> Blink cursor</label></div>' +
        '<details><summary>ANSI colors</summary><div class="palette">' +
        ansi
          .map(
            (k, i) =>
              '<input type="color" title="' +
              k +
              '" aria-label="' +
              k +
              '" data-ansi="' +
              i +
              '" value="' +
              esc(p.colors[i]) +
              '">',
          )
          .join('') +
        '</div></details></div></div>' +
        '<footer><button class="danger" id="remove" ' +
        (draft.profiles.length === 1 ? 'disabled' : '') +
        '>Delete</button><div class="grow"></div><button data-cancel>Cancel</button>' +
        '<button id="apply" class="secondary">Apply</button><button id="save" class="primary">Save changes</button></footer>',
      'editor',
    );
    const swatches = panel.querySelectorAll('[data-overlay]');
    function preview() {
      const el = $('preview');
      Object.assign(el.style, {
        color: p.fg,
        ...typeStyle(p),
      });
      paintBackground($('sampleBackground'), p, uploads);
      $('imageControls').hidden = $('clearImage').hidden = !p.image;
      $('overlayColor').value = overlayColor(p);
      $('overlayValue').textContent = (p.overlayStrength ?? 0) + '%';
      for (const b of swatches)
        b.setAttribute('aria-pressed', String(p.overlayStrength > 0 && b.dataset.overlay === overlayColor(p)));
      $('lightValue').textContent = (p.brightness ?? 35) + '%';
      if ($('opacityValue')) $('opacityValue').textContent = (p.opacity ?? 100) + '%';
      el.innerHTML =
        '<b style="color:' +
        p.accent +
        '">~/src</b> <span style="color:' +
        p.colors[4] +
        '">git:(main)</span> $ git status\n<span style="color:' +
        p.colors[2] +
        '">0123456789  0O 1Il  5S 8B</span>\n$ <span style="color:' +
        p.cursor +
        '">' +
        { block: '█', bar: '▏', underline: '_' }[p.shape] +
        '</span>';
    }
    $('shape').value = p.shape;
    $('smoothing').value = p.smoothing;
    $('weight').value = p.weight;
    if (!changed.has(p.id)) changed.set(p.id, new Set());
    const edits = changed.get(p.id);
    $('font').onclick = $('browseFonts').onclick = () =>
      browseFonts(p, (family) => {
        $('font').value = p.font = family;
        edits.add('font');
        preview();
      });
    $('allFonts').onclick = () => confirmTypography(draft.profiles, p, edits);
    const items = [...panel.querySelectorAll('aside .item:not([id])')];
    items.forEach(
      (b, i) =>
        (b.onclick = () => {
          selected = draft.profiles[i].id;
          render();
        }),
    );
    $('pname').oninput = (e) => {
      p.name = e.target.value.trim();
      items[draft.profiles.indexOf(p)].querySelector('span').textContent = p.name;
    };
    $('default').onchange = () => {
      draft.default = p.id;
      render();
    };
    const pickers = panel.querySelectorAll('[data-color]');
    const palette = panel.querySelectorAll('[data-ansi]');
    const seeds = panel.querySelectorAll('[data-seed]');
    const selectedItem = items[draft.profiles.indexOf(p)];
    function updateColors() {
      for (const b of pickers) b.value = p[b.dataset.color];
      for (const b of palette) b.value = p.colors[b.dataset.ansi];
      for (const b of seeds) b.setAttribute('aria-pressed', String(b.dataset.seed === p.bg));
      if (selectedItem) selectedItem.querySelector('.dot').style.color = p.accent;
      preview();
    }
    function background(bg) {
      p.bg = bg;
      if (p.matchColors !== false) Object.assign(p, matchedColors(bg));
      updateColors();
    }
    $('matchColors').onchange = (e) => {
      p.matchColors = e.target.checked;
      if (p.matchColors) background(p.bg);
    };
    for (const b of seeds) b.onclick = () => background(b.dataset.seed);
    for (const b of pickers) b.oninput = () => {
      if (b.dataset.color === 'bg') return background(b.value);
      p[b.dataset.color] = b.value;
      updateColors();
    };
    for (const b of palette) b.oninput = () => {
      p.colors[+b.dataset.ansi] = b.value;
      preview();
    };
    updateColors();
    function chooseOverlay(color) {
      p.overlayColor = color;
      if (!p.overlayStrength) {
        p.overlayStrength = 35;
        $('overlayStrength').value = p.overlayStrength;
      }
      preview();
    }
    $('overlayColor').oninput = (e) => chooseOverlay(e.target.value);
    for (const b of swatches) b.onclick = () => chooseOverlay(b.dataset.overlay);
    for (const k of ['brightness', 'opacity', 'overlayStrength']) {
      if ($(k)) $(k).oninput = (e) => {
        if (k === 'overlayStrength') p.overlayColor ??= p.accent;
        p[k] = Number(e.target.value);
        preview();
      };
    }
    const choose = $('chooseImage');
    choose.onclick = () => {
      $('save').disabled = $('apply').disabled = choose.disabled = true;
      wallpaperPicked = (data) => {
        if (choose !== $('chooseImage')) return;
        $('save').disabled = $('apply').disabled = choose.disabled = false;
        if (data === undefined) return;
        if (!data) return toast('Could not read this image. Try a smaller JPEG or PNG.');
        p.image = crypto.randomUUID();
        if (platform !== 'windows' && p.opacity == null) {
          p.opacity = 90;
          $('opacity').value = p.opacity;
        }
        uploads[p.image] = data;
        preview();
      };
      post('chooseWallpaper', { request: ++wallpaperRequest });
    };
    $('clearImage').onclick = () => {
      delete p.image;
      preview();
    };
    for (const k of [...Object.keys(typeFields).filter((key) => key !== 'font'), 'shape', 'blink'])
      $(k).oninput = (e) => {
        const el = e.target;
        if (Object.hasOwn(typeFields, k)) edits.add(k);
        p[k] =
          k === 'weight'
            ? Number(el.value)
            : el.type === 'number'
              ? Math.max(
                  +el.min,
                  Math.min(
                    +el.max,
                    k === 'line' ? Math.round(+el.value * 100) / 100 : Math.round(+el.value),
                  ),
                )
              : k === 'blink'
                ? el.checked
                : el.value;
        preview();
      };
    for (const k of ['size', 'line', 'spacing'])
      $(k).onblur = () => {
        $(k).value = p[k];
      };
    function addProfile(clone) {
      const next = structuredClone(p);
      next.id = selected = crypto.randomUUID();
      const names = new Set(draft.profiles.map((item) => item.name.toLowerCase()));
      const base = clone ? p.name || 'Profile' : 'New profile';
      let n = 1;
      do {
        const suffix = (clone ? ' copy' : '') + (n === 1 ? '' : ' ' + n);
        next.name = base.slice(0, 38 - suffix.length).trimEnd() + suffix;
        n++;
      } while (names.has(next.name.toLowerCase()));
      draft.profiles.push(next);
      render();
      $('pname').select();
    }
    $('create').onclick = () => addProfile(false);
    $('clone').onclick = () => addProfile(true);
    $('remove').onclick = () =>
      ask(
        'Delete ' + p.name + '?',
        'Affected tabs will switch to the default profile when you save.',
        'Delete',
        () => {
          draft.profiles = draft.profiles.filter((x) => x !== p);
          if (draft.default === p.id) draft.default = draft.profiles[0].id;
          selected = draft.default;
          render();
        },
        true,
      );
    function save(keepOpen) {
      const names = draft.profiles.map((x) => x.name.toLowerCase());
      if (
        new Set(names).size !== names.length ||
        names.includes('') ||
        draft.profiles.some((x) => !fonts.includes(x.font))
      )
        return toast('Choose a terminal font and a unique name for each profile.');
      // Profile editing may have overlapped a workspace change in another tab.
      const images = {};
      const stored = new Set(config.profiles.map((p) => p.image));
      for (const { image } of draft.profiles)
        if (image && uploads[image] && !stored.has(image)) images[image] = uploads[image];
      post('save', { settings: { ...config, default: draft.default, profiles: draft.profiles }, images, keepOpen });
      if (!keepOpen) hide();
    }
    $('apply').onclick = () => save(true);
    $('save').onclick = () => save(false);
  }
  render();
}
