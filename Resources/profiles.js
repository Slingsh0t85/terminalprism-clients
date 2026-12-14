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
  const font = platform === 'mac' ? 'Menlo' : platform === 'windows' ? 'Consolas' : 'DejaVu Sans Mono';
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
    fontFamily: JSON.stringify(p.font) + ', Menlo, Consolas, monospace',
    fontSize: Math.max(8, Math.min(60, p.size + zoom)),
    lineHeight: p.line,
    cursorStyle: p.shape,
    cursorBlink: p.blink,
  };
}
function applyTheme() {
  const style = document.documentElement.style;
  for (const k of ['bg', 'fg', 'accent']) style.setProperty('--' + k, profile[k]);
  style.colorScheme = parseInt(profile.bg.slice(3, 5), 16) > 140 ? 'light' : 'dark';
  const appearance = terminalOptions();
  term.options = appearance;
  remote?.appearance(appearance);
  requestAnimationFrame(fit);
}
function editor(key) {
  const draft = structuredClone(config);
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
              (draft.default === x.id ? '<kbd title="Default profile">' + icon('star') + '</kbd>' : '') +
              '</button>',
          )
          .join('') +
        '<hr><button id="create" class="item">' +
        icon('plus') +
        ' New profile</button></aside>' +
        '<div class="fields"><div class="row"><label class="grow">Profile name<input maxlength="38" id="pname" value="' +
        esc(p.name) +
        '"></label><label style="padding-top:18px"><input id="default" type="checkbox" ' +
        (p.id === draft.default ? 'checked disabled' : '') +
        '> Default</label></div>' +
        '<div class="preview" id="preview"></div>' +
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
        '</div>' +
        '<div class="row"><label class="grow">Font family<input id="font" list="fonts" value="' +
        esc(p.font) +
        '" autocomplete="off"><datalist id="fonts">' +
        fonts.map((f) => '<option value="' + esc(f) + '"></option>').join('') +
        '</datalist></label>' +
        '<label style="width:65px">Size<input type="number" min="8" max="48" id="size" value="' +
        p.size +
        '"></label>' +
        '<label style="width:82px">Line height<input type="number" min="1" max="2" step=".05" id="line" value="' +
        p.line +
        '"></label></div>' +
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
        '>Delete</button><div class="grow"></div><button data-cancel>Cancel</button><button id="save" class="primary">Save changes</button></footer>',
      'editor',
    );
    function preview() {
      const el = $('preview');
      Object.assign(el.style, {
        background: p.bg,
        color: p.fg,
        fontFamily: JSON.stringify(p.font) + ', monospace',
        fontSize: p.size + 'px',
        lineHeight: p.line,
      });
      el.innerHTML =
        '<b style="color:' +
        p.accent +
        '">~/projects</b> <span style="color:' +
        p.colors[4] +
        '">git:(main)</span> $ git status -sb\n<span style="color:' +
        p.colors[2] +
        '">## main</span>\n$ <span style="color:' +
        p.cursor +
        '">' +
        { block: '█', bar: '▏', underline: '_' }[p.shape] +
        '</span>';
    }
    $('shape').value = p.shape;
    preview();
    const items = [...panel.querySelectorAll('aside .item:not(#create)')];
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
    panel.querySelectorAll('[data-color]').forEach(
      (b) =>
        (b.oninput = () => {
          p[b.dataset.color] = b.value;
          preview();
        }),
    );
    panel.querySelectorAll('[data-ansi]').forEach(
      (b) =>
        (b.oninput = () => {
          p.colors[+b.dataset.ansi] = b.value;
          preview();
        }),
    );
    for (const k of ['font', 'size', 'line', 'shape', 'blink'])
      $(k).oninput = (e) => {
        const el = e.target;
        p[k] =
          el.type === 'number'
            ? Math.max(+el.min, Math.min(+el.max, +el.value))
            : k === 'blink'
              ? el.checked
              : el.value;
        preview();
      };
    $('create').onclick = () => {
      selected = crypto.randomUUID();
      const next = structuredClone(p);
      next.id = selected;
      next.name = 'New profile';
      draft.profiles.push(next);
      render();
      $('pname').select();
    };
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
    $('save').onclick = () => {
      const names = draft.profiles.map((x) => x.name.toLowerCase());
      if (
        new Set(names).size !== names.length ||
        names.includes('') ||
        draft.profiles.some((x) => !x.font.trim())
      )
        return toast('Choose a font and a unique name for each profile.');
      // Profile editing may have overlapped a workspace change in another tab.
      post('save', { settings: { ...config, default: draft.default, profiles: draft.profiles } });
      hide();
    };
  }
  render();
}
