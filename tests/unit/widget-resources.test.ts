import fs from "node:fs";
import path from "node:path";
import { WIDGET_POSE_SETS } from "@/lib/widget/copy";
import { WIDGET_PALETTES } from "@/lib/widget/palette";
import {
  WIDGET_FLAMES,
  WIDGET_LEVELS,
  WIDGET_LINE_TAPS,
  WIDGET_MAX_TIER,
  WIDGET_POSES,
  WIDGET_SCENES,
  WIDGET_STATES,
  WIDGET_TAPS,
} from "@/lib/widget/types";

const root = path.resolve(__dirname, "../..");
const res = path.join(root, "android/app/src/main/res");
const read = (file: string) => fs.readFileSync(path.join(res, file), "utf8");

/** name -> value for <color> or <string> resources in one values file. */
function resources(file: string, tag: "color" | "string"): Map<string, string> {
  const values = new Map<string, string>();
  for (const match of read(file).matchAll(new RegExp(`<${tag} name="([^"]+)"[^>]*>([^<]*)</${tag}>`, "g"))) {
    values.set(match[1], match[2]);
  }
  return values;
}

/** The attributes of the first element with this tag name. */
function attributes(xml: string, tag: string): Map<string, string> {
  const element = new RegExp(`<${tag}\\b([^>]*)>`).exec(xml);
  if (!element) throw new Error(`No <${tag}>`);
  return new Map([...element[1].matchAll(/([\w:]+)="([^"]*)"/g)].map((match) => [match[1], match[2]]));
}

const ROLES = {
  surface: "hafiz_widget_surface",
  textPrimary: "hafiz_widget_text_primary",
  textSecondary: "hafiz_widget_text_secondary",
  accent: "hafiz_widget_accent",
  accentText: "hafiz_widget_accent_text",
} as const;

describe("Android widget resources match lib/widget (spec 5.1, 9.5)", () => {
  it("gives the System theme the White and Dark palettes as resource colors", () => {
    const light = resources("values/colors.xml", "color");
    const dark = resources("values-night/colors.xml", "color");
    for (const [role, name] of Object.entries(ROLES) as [keyof typeof ROLES, string][]) {
      expect([name, light.get(name)]).toEqual([name, WIDGET_PALETTES.white[role]]);
      expect([name, dark.get(name)]).toEqual([name, WIDGET_PALETTES.dark[role]]);
    }
  });

  it("has the same widget strings in English and Arabic, with Arabic text", () => {
    const english = resources("values/strings.xml", "string");
    const arabic = resources("values-ar/strings.xml", "string");
    const widgetNames = (values: Map<string, string>) =>
      [...values.keys()].filter((name) => name.startsWith("hafiz_widget_")).sort();
    expect(widgetNames(arabic)).toEqual(widgetNames(english));
    expect(widgetNames(english)).toEqual(
      expect.arrayContaining([
        "hafiz_widget_small_label",
        "hafiz_widget_medium_label",
        "hafiz_widget_small_description",
        "hafiz_widget_medium_description",
        "hafiz_widget_open_app",
        "hafiz_widget_preview_count",
      ]),
    );
    for (const name of widgetNames(arabic)) {
      expect([name, /[؀-ۿ]/.test(arabic.get(name)!)]).toEqual([name, true]);
    }
    expect(english.get("hafiz_widget_small_label")).toBe("Hafiz streak");
    expect(arabic.get("hafiz_widget_medium_label")).toBe("وِرد حافظ");
  });

  it("has both sky crops and a flame for every scene and tier", () => {
    const kotlin = fs.readFileSync(
      path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget/WidgetArt.kt"),
      "utf8",
    );
    const art = (name: string) => fs.existsSync(path.join(res, `drawable-nodpi/${name}.webp`));
    for (const scene of WIDGET_SCENES) {
      for (const crop of ["sq", "wide"]) {
        const name = `hafiz_widget_scene_${scene}_${crop}`;
        expect([name, art(name), kotlin.includes(`R.drawable.${name}`)]).toEqual([name, true, true]);
      }
    }
    for (const layout of kotlin.matchAll(/R\.layout\.(hafiz_widget_\w+)/g)) {
      expect([layout[1], fs.existsSync(path.join(res, `layout/${layout[1]}.xml`))]).toEqual([layout[1], true]);
    }
    // One lit lamp per lifetime tier, 0 to WIDGET_MAX_TIER (WidgetArt.flame); the outline is flame_out.
    const flames = [...Array.from({ length: WIDGET_MAX_TIER + 1 }, (_, tier) => `lit_t${tier}`), "unlit", "out"];
    for (const flame of flames) {
      const name = `hafiz_widget_flame_${flame}`;
      expect([
        name,
        fs.existsSync(path.join(res, `drawable/${name}.xml`)),
        kotlin.includes(`R.drawable.${name}`),
      ]).toEqual([name, true, true]);
    }
  });

  it("gives a phone in night mode the night variant of every scene, with light ink (PHONE-2 G3)", () => {
    const art = fs.readFileSync(
      path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget/WidgetArt.kt"),
      "utf8",
    );
    const renderer = fs.readFileSync(
      path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget/WidgetRenderer.kt"),
      "utf8",
    );
    const mapping = /fun nightScene\(scene: String\): String =\s*when \(scene\) \{([\s\S]*?)\n    \}/.exec(art)![1];
    const nightOf = (scene: string): string => {
      for (const [, keys, value] of mapping.matchAll(/^\s*(.+?) -> ("\w+"|scene)$/gm)) {
        if (keys.trim() === "else" || [...keys.matchAll(/"(\w+)"/g)].some((m) => m[1] === scene)) {
          return value === "scene" ? scene : value.slice(1, -1);
        }
      }
      throw new Error(`No night scene for ${scene}`);
    };
    // The primary ink per scene, from WidgetArt.ink; light ink means a dark sky.
    const inks = new Map(
      [...art.matchAll(/"(\w+)" -> Ink\(color\("#([0-9A-F]{6})"\)/g)].map((m) => [m[1], m[2]] as const),
    );
    const luminance = (hex: string) => {
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      const linear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    };
    for (const scene of WIDGET_SCENES) {
      const night = nightOf(scene);
      expect([scene, (WIDGET_SCENES as readonly string[]).includes(night)]).toEqual([scene, true]);
      expect([scene, night, luminance(inks.get(night)!) > 0.5]).toEqual([scene, night, true]);
      // A sky that is already dark keeps itself.
      if (luminance(inks.get(scene) ?? "000000") > 0.5) expect([scene, night]).toEqual([scene, scene]);
    }
    // A done day turns gold at night, not plain night.
    expect(nightOf("radiant")).toBe("radiant_night");
    // From Android 12 the launcher picks each pair when it inflates, so the widget follows the phone
    // without Hafiz waking; before that the renderer reads the system's own night mode.
    expect(renderer).toContain("views.setColorInt(id, method, tone.day, tone.night)");
    expect(renderer).toContain('views.setIcon(id, "setImageIcon"');
    expect(renderer).toContain("Resources.getSystem().configuration.uiMode");
    expect(renderer).not.toMatch(/WidgetArt\.ink\(entry\.scene\)/);
  });

  it("packages the warm bounce, notification moods and lifetime artwork", () => {
    const names = fs.readdirSync(path.join(res, "drawable-nodpi"));
    for (const mood of ["wave", "warm", "eager", "ready", "shimmer"]) {
      expect(names).toContain(`zayt_n_${mood}.webp`);
    }
    for (let tier = 1; tier <= 8; tier++) {
      expect(names.filter((name) => name.startsWith(`hafiz_widget_prop_t${tier}_`))).toHaveLength(4);
    }
    const bounce = read("drawable/hafiz_widget_anim_warm_bounce.xml");
    const frames = [...bounce.matchAll(/@drawable\/(hafiz_widget_zayt_\w+)" android:duration="(\d+)"/g)];
    expect(frames.map((match) => match[1])).toEqual(["hafiz_widget_zayt_warm_loop_00", "hafiz_widget_zayt_warm_loop_01"]);
    expect(frames.reduce((sum, match) => sum + Number(match[2]), 0)).toBe(1800);
    for (const [, name] of frames) expect(names).toContain(name + ".webp");
  });

  it("draws one scene prop per lifetime tier in tier order, only beside Zayt and where it has room (5.9)", () => {
    const kotlin = (file: string) =>
      fs.readFileSync(path.join(root, `android/app/src/main/java/com/anonymous/hafiz/widget/${file}`), "utf8");
    const prop = /fun prop\(tier: Int, darkSky: Boolean\)[\s\S]*?\n    }\n/.exec(kotlin("WidgetArt.kt"))![0];
    const branches = [...prop.matchAll(/^      (\d|else) -> (.*)$/gm)];
    expect(branches.map((m) => m[1])).toEqual(["0", "1", "2", "3", "4", "5", "6", "7", "else"]);
    expect(branches[0][2]).toBe("0");
    const growth = ["shelf", "sprig_cup", "second_olive", "grove_window", "woven_rug", "window_star", "lantern_ring", "grove_in_bloom"];
    expect(growth).toHaveLength(WIDGET_MAX_TIER);
    for (const [index, name] of growth.entries()) {
      const tier = index + 1;
      const art = `hafiz_widget_prop_t${tier}_${name}`;
      expect([tier, branches[tier][2]]).toEqual([
        tier,
        `if (darkSky) R.drawable.${art}_dark else R.drawable.${art}`,
      ]);
      for (const file of [art, `${art}_dark`]) {
        expect([file, fs.existsSync(path.join(res, `drawable-nodpi/${file}.webp`))]).toEqual([file, true]);
      }
    }
    // Every scene layout of a bucket that draws the prop has the view, and no other scene layout has it.
    const renderer = kotlin("WidgetRenderer.kt");
    const buckets = [...renderer.matchAll(/^    ([A-Z_]+)\(R\.layout\.(\w+), R\.layout\.(\w+), R\.layout\.(\w+),([^\n]*)$/gm)];
    const aliases = new Map(
      [...read("values/hafiz_widget_layouts.xml").matchAll(/name="(\w+)">@layout\/(\w+)</g)].map((m) => [m[1], m[2]]),
    );
    const file = (name: string) => aliases.get(name) ?? name;
    const withProp = (name: string) => read(`layout/${file(name)}.xml`).includes('android:id="@+id/widget_prop"');
    expect(buckets.length).toBeGreaterThan(10);
    for (const [, bucket, scene, , , rest] of buckets) {
      expect([bucket, scene, withProp(scene)]).toEqual([bucket, scene, rest.includes("propView = true")]);
    }
    // Only where Zayt's feet stand inside the card, so the prop stands beside them and is never at
    // Zayt's hand (4.4: no props held by Zayt).
    const room = buckets.filter(([, , , , , rest]) => rest.includes("propView = true") && !rest.includes("propRoom = false"));
    expect(room.map((m) => m[1]).sort()).toEqual(["TALL", "TALL_ROOMY", "TILE"]);
    expect(renderer).toContain("if (bucket.propView && pose != null) {");
    expect(renderer).toContain("val prop = if (zayt != null && bucket.propRoom && sky != null) sky.ink { WidgetArt.prop(entry.tier");
  });

  it("keeps the roomy 4 by 2 identical to the regular one except for Zayt's width cap", () => {
    const body = (file: string) => read(`layout/${file}.xml`).replace(/^<\?xml[^>]*>\n<!--[\s\S]*?-->/, "");
    const regular = body("hafiz_widget_wide");
    const roomy = body("hafiz_widget_wide_roomy");
    expect(regular).toContain('android:maxWidth="112dp"');
    expect(roomy).toContain('android:maxWidth="165dp"');
    expect(roomy.replace('android:maxWidth="165dp"', 'android:maxWidth="112dp"')).toBe(regular);
  });

  it("shows the whole Zayt, shadow included, in every layout with art (PHONE-2 G2)", () => {
    const kotlin = fs.readFileSync(
      path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget/WidgetRenderer.kt"),
      "utf8",
    );
    const layouts = new Set(
      [...kotlin.matchAll(/^    [A-Z_]+\(R\.layout\.(hafiz_widget_\w+),[^\n]*art = true/gm)].map((m) => m[1]),
    );
    expect([...layouts].sort()).toEqual(
      [
        "hafiz_widget_compact",
        "hafiz_widget_short",
        "hafiz_widget_strip",
        "hafiz_widget_tile",
        "hafiz_widget_wide",
        "hafiz_widget_wide_low",
        "hafiz_widget_wide_roomy",
        "hafiz_widget_wide_tall",
      ].sort(),
    );
    expect(read("values/dimens.xml")).toMatch(/<dimen name="hafiz_widget_zayt_ground">[1-9]\d*dp<\/dimen>/);
    for (const layout of layouts) {
      const xml = read(`layout/${layout}.xml`);
      const art = attributes(xml.slice(xml.indexOf('android:id="@+id/widget_art"') - 40), "FrameLayout");
      // No negative margin pushes the figure past an edge of the widget.
      for (const [name, value] of art) {
        if (name.startsWith("android:layout_margin")) expect([layout, name, value.startsWith("-")]).toEqual([layout, name, false]);
      }
      const frame = attributes(xml.slice(xml.indexOf('android:id="@+id/widget_art"')), "FrameLayout");
      if (layout === "hafiz_widget_wide_tall") {
        // The tall 4 by 2 centres Zayt above the week row, inside the row's own height.
        expect(frame.get("android:layout_gravity")).toBe("center");
      } else {
        // Everywhere else Zayt stands on the ground gap at the bottom of its slot.
        expect([layout, art.get("android:layout_marginBottom")]).toEqual([layout, "@dimen/hafiz_widget_zayt_ground"]);
        expect([layout, frame.get("android:layout_gravity")?.split("|").includes("bottom")]).toEqual([layout, true]);
      }
    }
  });

  it("keeps Zayt's slot on the tall 4 by 2 still when the line rewraps (PHONE-2 G4)", () => {
    const xml = read("layout/hafiz_widget_wide_tall.xml");
    // The text column is the first vertical LinearLayout after the top row; its width only grows
    // past its minimum for the flame and count, never for the line or the Later time.
    const column = attributes(xml.slice(xml.indexOf("<!-- The line and the Later time")), "LinearLayout");
    const dp = (value: string | undefined) => Number(/^(\d+)dp$/.exec(value ?? "")?.[1] ?? NaN);
    const minWidth = dp(column.get("android:minWidth"));
    const start = dp(column.get("android:paddingStart"));
    for (const id of ["widget_line", "widget_later"]) {
      const view = attributes(xml.slice(xml.indexOf(`android:id="@+id/${id}"`) - 40), "TextView");
      const cap = dp(view.get("android:maxWidth"));
      expect([id, start + cap <= minWidth]).toEqual([id, true]);
    }
    // Zayt's frame takes the rest of the row by weight, so only the column can move it.
    const art = attributes(xml.slice(xml.indexOf('android:id="@+id/widget_art"') - 40), "FrameLayout");
    expect([art.get("android:layout_width"), art.get("android:layout_weight")]).toEqual(["0dp", "1"]);
  });

  it("opens each motion on the same vector as its reduced-motion pose", () => {
    const kotlin = fs.readFileSync(
      path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget/WidgetZayt.kt"),
      "utf8",
    );
    const poses = [...kotlin.matchAll(/^  [A-Z_]+\(R\.drawable\.(hafiz_zayt_\w+), R\.id\.(\w+)\)/gm)];
    const stills = poses.map((m) => m[1]);
    const player = read("layout/hafiz_zayt_player.xml");
    expect([...player.matchAll(/android:id="@\+id\/(zayt_layer_\w+)"/g)].map((m) => m[1])).toEqual(
      poses.map((m) => m[2]),
    );
    const layers = [...player.matchAll(/android:(?:src|indeterminateDrawable)="@drawable\/(\w+)"/g)];
    expect(stills.length).toBeGreaterThan(0);
    expect(layers).toHaveLength(stills.length);
    for (const [index, [, layer]] of layers.entries()) {
      const xml = read(`drawable/${layer}.xml`);
      const first = /android:drawable="@drawable\/(\w+)"/.exec(xml)?.[1] ?? layer;
      expect([layer, first]).toEqual([layer, stills[index]]);
      const vector = read(`drawable/${first}.xml`);
      for (const [, target] of xml.matchAll(/<target android:name="(\w+)"/g)) {
        expect(vector).toContain(`android:name="${target}"`);
      }
      for (const [, frame] of xml.matchAll(/<item android:drawable="@drawable\/(\w+)"/g)) {
        expect(read(`drawable/${frame}.xml`)).toContain("<vector");
      }
    }
  });

  it("maps every v4 state, level and set pose to a player layer, and keeps the last hour still (4.3, 4.4, P-09)", () => {
    const kotlin = fs.readFileSync(
      path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget/WidgetZayt.kt"),
      "utf8",
    );
    const forEntry = /fun forEntry[\s\S]*?else -> openDay\(entry\)/.exec(kotlin)![0];
    const openDay = /private fun openDay[\s\S]*?\n    }\n/.exec(kotlin)![0];
    // States the vector player names directly; the rest go through the level ladder.
    const named = [...forEntry.matchAll(/"(\w+)"/g)].map((m) => m[1]);
    const laddered = ["begin", "fresh_start", "open_day", "open_evening", "make_up", "earn_back_open"];
    expect([...named, ...laddered].sort()).toEqual([...WIDGET_STATES].sort());
    for (const level of WIDGET_LEVELS.filter((level) => level !== "none" && level !== "calm")) {
      expect([level, openDay.includes(`"${level}" ->`)]).toEqual([level, true]);
    }
    // Every pose a variant names is one JavaScript can send in an open-day set.
    const openPoses = new Set<string>([
      ...WIDGET_POSE_SETS.calm,
      ...WIDGET_POSE_SETS.warm,
      ...WIDGET_POSE_SETS.eager,
      ...WIDGET_POSE_SETS.ready,
      ...WIDGET_POSE_SETS.welcome,
    ]);
    for (const [, pose] of openDay.matchAll(/"(\w+)"(?= ->|,)/g)) {
      if ((WIDGET_LEVELS as readonly string[]).includes(pose)) continue;
      expect([pose, openPoses.has(pose)]).toEqual([pose, true]);
    }
    // The last hour shows only ImageView layers, which never animate.
    const player = read("layout/hafiz_zayt_player.xml");
    const layerOf = new Map(
      [...kotlin.matchAll(/^  ([A-Z_]+)\(R\.drawable\.\w+, R\.id\.(\w+)\)/gm)].map((m) => [m[1], m[2]]),
    );
    const last = /"last" -> when \(pose\) \{[\s\S]*?\n        \}/.exec(openDay)![0];
    const lastLayers = [...last.matchAll(/-> ([A-Z_]+)/g)].map((m) => m[1]);
    expect(lastLayers.sort()).toEqual(["EAGER_STILL", "READY", "READY_SET"]);
    for (const name of lastLayers) {
      const id = layerOf.get(name)!;
      expect([name, new RegExp(`<ImageView android:id="@\\+id/${id}"`).test(player)]).toEqual([name, true]);
    }
  });

  it("plays the done and milestone celebrations once, then idles in a breath and blink loop (PHONE-2 G1)", () => {
    const player = read("layout/hafiz_zayt_player.xml");
    const layer = (id: string) => new RegExp(`<(\\w+) android:id="@\\+id/${id}"[^>]*>`).exec(player)![0];
    // The layers a done or milestone day rests on loop for good; reduced motion shows widget_zayt's still.
    for (const [id, loop] of [
      ["zayt_layer_done", "hafiz_zayt_done_loop"],
      ["zayt_layer_milestone", "hafiz_zayt_milestone_loop"],
    ]) {
      expect(layer(id)).toContain(`android:indeterminateDrawable="@drawable/${loop}"`);
      const xml = read(`drawable/${loop}.xml`);
      const animators = [...xml.matchAll(/<objectAnimator [^>]*>/g)].map((m) => m[0]);
      expect(animators.length).toBeGreaterThan(0);
      for (const animator of animators) expect(animator).toContain('android:repeatCount="infinite"');
      expect([...xml.matchAll(/<target android:name="(\w+)"/g)].map((m) => m[1])).toEqual(
        expect.arrayContaining(["breath", "blink"]),
      );
    }
    // The hop and the turn play once on body and lids, then hand over to the same loop on the breath
    // and blink groups, which no celebration track touches.
    for (const clip of ["hafiz_zayt_hop", "hafiz_zayt_turn"]) {
      const xml = read(`drawable/${clip}.xml`);
      const targets = [...xml.matchAll(/<target android:name="(\w+)">([\s\S]*?)<\/target>/g)];
      for (const [, target, body] of targets) {
        const animators = [...body.matchAll(/<objectAnimator [^>]*>/g)].map((m) => m[0]);
        const loops = ["breath", "blink"].includes(target);
        for (const animator of animators) {
          expect([clip, target, /repeatCount="infinite"/.test(animator)]).toEqual([clip, target, loops]);
          expect([clip, target, /startOffset="\d+"/.test(animator)]).toEqual([clip, target, loops]);
        }
      }
      expect(targets.map((m) => m[1])).toEqual(expect.arrayContaining(["breath", "blink"]));
    }
  });

  it("builds every 4.4 set from parseable poses and no retired face (P-03, P-10)", () => {
    const retired = ["worried", "anxious", "panicked", "relieved", "lonely", "fretful", "nervous", "frantic", "impatient"];
    for (const [set, poses] of Object.entries(WIDGET_POSE_SETS)) {
      for (const pose of poses as readonly string[]) {
        expect([set, pose, (WIDGET_POSES as readonly string[]).includes(pose)]).toEqual([set, pose, true]);
        expect([set, pose, retired.includes(pose)]).toEqual([set, pose, false]);
      }
    }
  });

  it("bundles no retired face, red ember, ember loop or reddening sky, and nothing names one (WP-22)", () => {
    const retired = /(worried|anxious|panicked|relieved|lonely|fretful|nervous|frantic|impatient|ember_red|ember_\w+_(dim|loop)|dawn_red|flame_motion)/;
    const bundled = ["drawable", "drawable-nodpi", "layout"].flatMap((dir) => fs.readdirSync(path.join(res, dir)));
    expect(bundled.filter((name) => retired.test(name))).toEqual([]);
    const sources = [
      ...["drawable", "layout"].flatMap((dir) =>
        fs.readdirSync(path.join(res, dir)).map((name) => path.join(res, dir, name)),
      ),
      ...fs
        .readdirSync(path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget"))
        .map((name) => path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget", name)),
    ];
    for (const file of sources) {
      const text = fs.readFileSync(file, "utf8").replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect([path.basename(file), retired.exec(text)?.[0] ?? null]).toEqual([path.basename(file), null]);
    }
  });

  it("gives the wide sizes a Later time view, in every layout they use", () => {
    const renderer = fs.readFileSync(
      path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget/WidgetRenderer.kt"),
      "utf8",
    );
    const layouts = new Set(
      [...renderer.matchAll(/^\s+\w+\(R\.layout\.(hafiz_widget_\w+),[^\n]*laterView = true/gm)].map(
        (match) => match[1],
      ),
    );
    expect([...layouts].sort()).toEqual(["hafiz_widget_wide", "hafiz_widget_wide_roomy", "hafiz_widget_wide_tall"]);
    for (const layout of layouts) {
      expect([layout, read(`layout/${layout}.xml`).includes('android:id="@+id/widget_later"')]).toEqual([layout, true]);
    }
    for (const layout of ["hafiz_widget_tile", "hafiz_widget_short", "hafiz_widget_strip", "hafiz_widget_compact"]) {
      expect([layout, read(`layout/${layout}.xml`).includes("widget_later")]).toEqual([layout, false]);
    }
  });

  it("opens al-Kahf only where its line shows: never on COMPACT or TINY beside a count, nor the small tile with Zayt (4.6)", () => {
    const renderer = fs.readFileSync(
      path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget/WidgetRenderer.kt"),
      "utf8",
    );
    const bucket = (name: string) => {
      const match = new RegExp(`^\\s+${name}\\(R\\.layout[^\\n]*`, "m").exec(renderer);
      if (!match) throw new Error(`No bucket ${name}`);
      return match[0];
    };
    // These sizes hide the line, so the entry's own tap and label must apply there.
    expect(bucket("COMPACT")).toContain("lineWithCount = false");
    expect(bucket("TINY")).toContain("lineWithCount = false");
    expect(bucket("TILE_SMALL")).toContain("lineBesideZayt = false");
    expect(renderer).toContain("val lineTap = entry.lineTap?.takeIf { line != null }");
    expect(renderer).toContain(
      "views.setContentDescription(android.R.id.background, if (lineTap != null) entry.lineDescription else entry.contentDescription)",
    );
    expect(renderer).toContain(
      "views.setOnClickPendingIntent(android.R.id.background, tapIntent(context, lineTap ?: entry.tap))",
    );
    expect(renderer).not.toContain("tapIntent(context, entry.tap)");
  });

  it("wakes nothing for the widget: the boundary alarm is non-wakeup RTC (D-60)", () => {
    const scheduler = fs.readFileSync(
      path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget/WidgetScheduler.kt"),
      "utf8",
    );
    expect(scheduler).toContain("AlarmManager.RTC,");
    expect(scheduler).not.toContain("RTC_WAKEUP");
  });

  it("lets the Kotlin parser accept exactly the states, scenes, poses and flames JavaScript sends", () => {
    const kotlin = fs.readFileSync(
      path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget/WidgetTimeline.kt"),
      "utf8",
    );
    const set = (name: string) => {
      const match = new RegExp(`val ${name} = setOf\\(([^)]*)\\)`).exec(kotlin);
      if (!match) throw new Error(`No ${name} in WidgetTimeline.kt`);
      return [...match[1].matchAll(/"([a-z_]+)"/g)].map((value) => value[1]).sort();
    };
    expect(set("STATES")).toEqual([...WIDGET_STATES].sort());
    expect(set("SCENES")).toEqual([...WIDGET_SCENES].sort());
    expect(set("POSES")).toEqual([...WIDGET_POSES].sort());
    expect(set("FLAMES")).toEqual([...WIDGET_FLAMES].sort());
    expect(set("LEVELS")).toEqual([...WIDGET_LEVELS].sort());
    expect(set("TAPS")).toEqual([...WIDGET_TAPS].sort());
    expect(set("LINE_TAPS")).toEqual([...WIDGET_LINE_TAPS].sort());
    expect(kotlin).toContain(`const val MAX_TIER = ${WIDGET_MAX_TIER}`);
    expect(kotlin).toContain("const val VERSION = 5");
  });

  it("parses and draws the 4 by 2 month ring: above the week row when tall, in its place otherwise (GR1-06, 4.5)", () => {
    const widget = (name: string) =>
      fs.readFileSync(path.join(root, `android/app/src/main/java/com/anonymous/hafiz/widget/${name}`), "utf8");
    const layout = (name: string) => fs.readFileSync(path.join(root, `android/app/src/main/res/layout/${name}.xml`), "utf8");
    const parser = widget("WidgetTimeline.kt");
    expect(parser).toContain('private val MONTH_KEYS = setOf("label", "short", "percent")');
    expect(parser).toMatch(/"week",\s+"month", "contentDescription"/);
    const renderer = widget("WidgetRenderer.kt");
    for (const bucket of ["TALL_ROOMY", "TALL"]) {
      expect(new RegExp(`${bucket}\\(R\\.layout[^\\n]*monthView = true, monthWithWeek = true`).test(renderer)).toBe(true);
    }
    for (const bucket of ["WIDE_ROOMY", "WIDE", "WIDE_LOW"]) {
      const line = new RegExp(`\\n    ${bucket}\\(R\\.layout[^\\n]*`).exec(renderer)![0];
      expect(line).toContain("monthView = true");
      expect(line).not.toContain("monthWithWeek = true");
    }
    expect(renderer).toContain("R.drawable.hafiz_widget_month_ring_dark else R.drawable.hafiz_widget_month_ring");
    for (const name of ["hafiz_widget_wide_tall", "hafiz_widget_wide", "hafiz_widget_wide_roomy", "hafiz_widget_wide_low"]) {
      expect(layout(name)).toContain('layout="@layout/hafiz_widget_month"');
    }
    const month = layout("hafiz_widget_month");
    expect(month).toContain('android:id="@+id/widget_month_label"');
    expect(month).toContain('android:maxLines="1"');
    expect(month).toContain('android:visibility="gone"');
  });

  it("declares the four receivers unexported, boot completed, and no exact alarms for the widget", () => {
    const manifest = fs.readFileSync(path.join(root, "android/app/src/main/AndroidManifest.xml"), "utf8");
    for (const receiver of [
      ".widget.HafizWidgetSmallProvider",
      ".widget.HafizWidgetMediumProvider",
      ".widget.HafizPageWidgetProvider",
      ".widget.HafizWidgetSystemReceiver",
    ]) {
      const element = new RegExp(`<receiver android:name="${receiver.replace(/\./g, "\\.")}"([^>]*)>`).exec(manifest);
      expect([receiver, element?.[1].includes('android:exported="false"')]).toEqual([receiver, true]);
    }
    expect(manifest).toContain('<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED"/>');
    // D-19: SCHEDULE_EXACT_ALARM is for the reminders only; USE_EXACT_ALARM is never declared, and
    // the widget's boundary alarms stay inexact and non-waking (3.13).
    expect(manifest).toContain('<uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM"/>');
    expect(manifest).not.toMatch(/android:name="android.permission.USE_EXACT_ALARM"/);
    const scheduler = fs.readFileSync(path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget/WidgetScheduler.kt"), "utf8");
    expect(scheduler).not.toMatch(/setExact|RTC_WAKEUP|setAlarmClock/);
    for (const action of ["BOOT_COMPLETED", "MY_PACKAGE_REPLACED", "TIMEZONE_CHANGED", "TIME_SET", "LOCALE_CHANGED"]) {
      expect(manifest).toContain(`<action android:name="android.intent.action.${action}"/>`);
    }
  });

  it("gives every provider the sizes and settings of spec 3.1 and engagement 4.10", () => {
    const expected = {
      small: {
        "android:minWidth": "110dp",
        "android:minHeight": "110dp",
        "android:targetCellWidth": "2",
        "android:targetCellHeight": "2",
        "android:minResizeWidth": "100dp",
        "android:minResizeHeight": "40dp",
        "android:maxResizeWidth": "400dp",
        "android:maxResizeHeight": "300dp",
      },
      medium: {
        "android:minWidth": "250dp",
        "android:minHeight": "130dp",
        "android:targetCellWidth": "4",
        "android:targetCellHeight": "2",
        "android:minResizeWidth": "250dp",
        "android:minResizeHeight": "130dp",
        "android:maxResizeWidth": "560dp",
        "android:maxResizeHeight": "300dp",
      },
      // 4.10: a 2 by 2 that resizes to 4 by 2 for its second line.
      page: {
        "android:minWidth": "110dp",
        "android:minHeight": "110dp",
        "android:targetCellWidth": "2",
        "android:targetCellHeight": "2",
        "android:minResizeWidth": "110dp",
        "android:minResizeHeight": "110dp",
        "android:maxResizeWidth": "560dp",
        "android:maxResizeHeight": "300dp",
      },
    };
    for (const kind of ["small", "medium", "page"] as const) {
      const info = attributes(read(`xml/hafiz_widget_${kind}_info.xml`), "appwidget-provider");
      expect(Object.fromEntries(info)).toEqual({
        "xmlns:android": "http://schemas.android.com/apk/res/android",
        ...expected[kind],
        "android:resizeMode": "horizontal|vertical",
        "android:updatePeriodMillis": "3600000",
        "android:initialLayout": "@layout/hafiz_widget_message",
        "android:previewLayout": `@layout/hafiz_widget_preview_${kind}`,
        "android:previewImage": `@drawable/hafiz_widget_preview_${kind}`,
        "android:description": `@string/hafiz_widget_${kind}_description`,
        "android:widgetCategory": "home_screen",
      });
    }
  });

  it("names the Today's page widget in both languages and draws it without Zayt, a count or a lamp (4.10)", () => {
    const english = resources("values/strings.xml", "string");
    const arabic = resources("values-ar/strings.xml", "string");
    expect(english.get("hafiz_widget_page_label")).toBe("Today\\'s page");
    expect(arabic.get("hafiz_widget_page_label")).toBe("صفحة اليوم");
    // 8.7 w.picker.page.
    expect(english.get("hafiz_widget_page_description")).toBe("Today\\'s first page in your review.");
    expect(arabic.get("hafiz_widget_page_description")).toBe("أول صفحة في مراجعة اليوم.");
    const manifest = fs.readFileSync(path.join(root, "android/app/src/main/AndroidManifest.xml"), "utf8");
    expect(manifest).toMatch(
      /<receiver android:name="\.widget\.HafizPageWidgetProvider" android:exported="false" android:label="@string\/hafiz_widget_page_label">[\s\S]*?android:resource="@xml\/hafiz_widget_page_info"\/>/,
    );
    for (const layout of ["hafiz_widget_page", "hafiz_widget_page_wide", "hafiz_widget_preview_page"]) {
      const xml = read(`layout/${layout}.xml`);
      for (const id of ["widget_zayt", "widget_count", "widget_flame", "widget_art", "widget_scene"]) {
        expect([layout, id, xml.includes(id)]).toEqual([layout, id, false]);
      }
    }
    for (const layout of ["hafiz_widget_page", "hafiz_widget_page_wide"]) {
      const xml = read(`layout/${layout}.xml`);
      for (const id of ["widget_bg", "widget_page_label", "widget_page_title", "widget_page_detail"]) {
        expect([layout, id, xml.includes(`android:id="@+id/${id}"`)]).toEqual([layout, id, true]);
      }
    }
    const aliases = read("values/hafiz_widget_layouts.xml");
    expect(aliases).toContain('<item type="layout" name="hafiz_widget_page_system">@layout/hafiz_widget_page</item>');
    expect(aliases).toContain('<item type="layout" name="hafiz_widget_page_wide_system">@layout/hafiz_widget_page_wide</item>');
    const renderer = fs.readFileSync(
      path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget/PageWidgetRenderer.kt"),
      "utf8",
    );
    // The 2 by 2 shows the title, the 4 by 2 the detail too; the tap is the entry's own.
    expect(renderer).toContain("SQUARE(R.layout.hafiz_widget_page, R.layout.hafiz_widget_page_system, 110f, 110f, detail = false)");
    expect(renderer).toContain("WIDE(R.layout.hafiz_widget_page_wide, R.layout.hafiz_widget_page_wide_system, 250f, 110f, detail = true)");
    expect(renderer).toContain("WidgetRenderer.tapIntent(context, entry.tap)");
    const work = fs.readFileSync(path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget/WidgetWork.kt"), "utf8");
    expect(work).toContain("PageWidgetRenderer.renderAll(context, manager, pageIds, page, pageSelection, appearance)");
    expect(work).toContain("pageSelection?.nextBoundary");
  });

  it("never autosizes widget text", () => {
    for (const file of fs.readdirSync(path.join(res, "layout")).filter((name) => name.startsWith("hafiz_widget_"))) {
      expect([file, /autoSize/.test(read(`layout/${file}`))]).toEqual([file, false]);
    }
  });
});
