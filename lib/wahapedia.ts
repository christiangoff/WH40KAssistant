import * as cheerio from "cheerio";
import { createHash } from "crypto";
import type { AnyNode } from "domhandler";
import type { MFMPricingTier } from "./mfm";
import { parseTier } from "./mfm";
import { normalizeFactionName } from "./text";

export interface WeaponProfile {
  name: string;
  type: "ranged" | "melee";
  range: string;
  attacks: string;
  bsWs: string;
  strength: string;
  ap: string;
  damage: string;
  abilities: string;
  /**
   * Firing-profile name for multi-profile weapons (e.g. "Focused" / "Dispersed"
   * on the Stormsurge's pulse blast cannon). Every profile of one weapon shares
   * the same `name`, so weapon selection keys on `name` and picking the weapon
   * brings in all its profiles.
   */
  profile?: string;
}

/** Display label for a weapon row: "<name> – <profile>" when it has a profile. */
export function weaponLabel(w: Pick<WeaponProfile, "name" | "profile">): string {
  return w.profile ? `${w.name} – ${w.profile}` : w.name;
}

export interface PointsEntry {
  models: number;
  points: number;
}

export interface CompositionGroup {
  min: number;
  max: number;
  /** Raw label with any trailing "model(s)" stripped, e.g. "Nob", "Guardian Defenders". */
  label: string;
}

export interface ModelProfile {
  /** e.g. "Boy" / "Nob" — undefined when the datasheet has only one profile. */
  name?: string;
  /** e.g. "(⌀32mm)". */
  base?: string;
  M: string;
  T: string;
  Sv: string;
  W: string;
  Ld: string;
  OC: string;
}

export interface Stratagem {
  name: string;
  cp: string;
  type: string;
  legend: string;
  when: string;
  target: string;
  effect: string;
  restrictions?: string;
}

export interface UnitStats {
  name: string;
  faction: string;
  M: string;
  T: string;
  Sv: string;
  W: string;
  Ld: string;
  OC: string;
  invuln?: string;
  /**
   * One entry per model type on the datasheet — almost always length 1
   * (profile 0 always matches the top-level M/T/Sv/W/Ld/OC above), but some
   * datasheets pack more than one model type under one unit (e.g. Ork Boyz
   * is "Boy" (W1) plus a tougher built-in "Nob" (W3), sharing the same
   * weapon options and one UNIT COMPOSITION) — check `.length > 1` before
   * treating a unit as having multiple model types. Always populated (even
   * for the common case) because it's also where each model's base size
   * lives, for the battle simulator's board.
   */
  model_profiles?: ModelProfile[];
  keywords: string[];
  abilities: { name: string; description: string }[];
  weapons: WeaponProfile[];
  wargear_options: string[];
  /** UNIT COMPOSITION model lines, e.g. "1 Crisis Shas'vre · 2-5 Crisis Shas'ui". */
  unit_composition?: string;
  /** Same lines as unit_composition, parsed to {min,max,label} — used to split
   *  a squad's model_count across model_profiles (see allocateModelProfiles). */
  composition_groups?: CompositionGroup[];
  /** The "This/Every model is equipped with: …" sentence, verbatim. */
  equipped_with?: string;
  /** Default per-model loadout from "…is equipped with:", e.g. { "twin smart missile system": 2 }. */
  default_equipment?: { weapon: string; count: number }[];
  /** DAMAGED bracket, e.g. { threshold: "1-5 WOUNDS REMAINING", effect: "While this model has…" }. */
  damaged?: { threshold: string; effect: string };
  /** TRANSPORT capacity text, verbatim, e.g. "This model has a transport
   *  capacity of 12 T'AU EMPIRE INFANTRY models. It cannot transport…" —
   *  only present on datasheets with the TRANSPORT keyword. */
  transport_capacity?: string;
  /** LEADER or SUPPORT: unit names this CHARACTER can attach to, e.g. ["TACTICAL SQUAD", …]. */
  leader_units?: string[];
  /** Which core ability grants the attach-list above. A Support character
   *  can still join a Bodyguard unit, but — unlike a Leader — cannot be
   *  fielded unattached/solo. Undefined for a unit with no attach-list. */
  attach_type?: "leader" | "support";
  /** Other CORE ABILITIES values this unit has, beyond Leader/Support
   *  (already shown separately above) — e.g. "Deadly Demise D3", "Firing
   *  Deck 2", "Deep Strike". Comma-joined when more than one applies. */
  core_abilities?: string;
  /** Which faction-wide Army Rule (see the faction-level armyRuleName/Text)
   *  this specific unit has access to, verbatim — e.g. "Cabal of Sorcerers"
   *  or "Cabal of Sorcerers (Aspiring Sorcerer only)". Not every unit in a
   *  faction has this; some grant a faction's rule only through specific
   *  models (e.g. only a squad's embedded Sorcerer, not the squad itself). */
  army_rules?: string;
  points_per_model?: number;
  points_table: PointsEntry[];
  /** Pricing tiers sourced from the Munitorum Field Manual (40k-rules.warhammer-community.com, formerly mfm.warhammer-community.com). */
  mfm_tiers?: MFMPricingTier[];
  /** Costed weapon/wargear upgrades from the MFM "WARGEAR OPTIONS" block (+N pts per copy equipped). */
  mfm_wargear?: { weapon: string; points: number }[];
}

const normalizeProfileLabel = (s: string) => s.toUpperCase().replace(/[^A-Z]/g, "").replace(/S$/, "");

/**
 * Splits a squad's model_count across its model_profiles per the datasheet's
 * UNIT COMPOSITION ranges — e.g. a 15-model Ork Boyz squad is 1 Nob + 14 Boy
 * (the regular-model profile fills up to its own max before the special
 * profile's count climbs past its minimum); a 20-model squad is 2 Nob + 18
 * Boy. Falls back to one bucket of the whole squad at the datasheet's
 * top-level W for the (vast majority of) units with a single profile.
 */
export function allocateModelProfiles(
  stats: Pick<UnitStats, "model_profiles" | "composition_groups" | "W">,
  modelCount: number
): { profile: ModelProfile; count: number }[] {
  const profiles = stats.model_profiles;
  if (!profiles || profiles.length <= 1) {
    return [{ profile: { M: "-", T: "-", Sv: "-", W: stats.W, Ld: "-", OC: "-" }, count: Math.max(0, modelCount) }];
  }

  const groups = stats.composition_groups ?? [];
  const entries = profiles.map((p) => {
    const key = p.name ? normalizeProfileLabel(p.name) : "";
    const g = key ? groups.find((g) => normalizeProfileLabel(g.label) === key) : undefined;
    return { profile: p, min: g?.min ?? 0, max: g?.max ?? Infinity };
  });

  const counts = entries.map((e) => Math.max(0, e.min));
  let remaining = modelCount - counts.reduce((s, c) => s + c, 0);

  if (remaining > 0) {
    for (let i = 0; i < entries.length && remaining > 0; i++) {
      const take = Math.max(0, Math.min(entries[i].max - counts[i], remaining));
      counts[i] += take;
      remaining -= take;
    }
    // Squad is bigger than every profile's max combined (shouldn't happen for
    // a legally-sized squad) — put the rest on the last profile so the total
    // always matches modelCount exactly, rather than silently dropping models.
    if (remaining > 0) counts[counts.length - 1] += remaining;
  } else if (remaining < 0) {
    // Squad is smaller than the composition minimum (e.g. stale/custom size)
    // — shrink from the last (typically the "special") profile first.
    for (let i = counts.length - 1; i >= 0 && remaining < 0; i--) {
      const give = Math.min(counts[i], -remaining);
      counts[i] -= give;
      remaining += give;
    }
  }

  return entries.map((e, i) => ({ profile: e.profile, count: counts[i] })).filter((e) => e.count > 0);
}

export async function scrapeWahapediaUnit(url: string): Promise<UnitStats> {
  const response = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.5",
      Connection: "keep-alive",
    },
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
  }

  const html = await response.text();
  const $ = cheerio.load(html);

  // Faction from URL path e.g. /factions/space-marines/
  let faction = "";
  const urlMatch = url.match(/\/factions\/([^/]+)\//);
  if (urlMatch) {
    faction = urlMatch[1].replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }

  // Unit name. Wahapedia's <title> is "<A> — <B> [Warhammer 40,000 <edition>
  // edition]" where one of A/B is the faction and the other the unit name — 10th
  // edition puts the faction first ("Space Marines — Terminator Squad [...]"),
  // 11th edition puts the unit first ("Terminator Squad — Space Marines [...]").
  // So drop the [edition] suffix, split on the dash, and keep whichever segment
  // isn't the faction (which we already know from the URL). The <h1>, formatted
  // "<Faction> – <Unit>" in both editions, is the fallback. Raw title last.
  const rawTitle = $("title").text().trim();
  const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const factionKey = normName(faction);

  const pickUnitSegment = (text: string): string => {
    const segs = text
      .split(/\s+[—–]\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (segs.length < 2) return segs[0] ?? "";
    const nonFaction = factionKey ? segs.filter((s) => normName(s) !== factionKey) : segs;
    return (nonFaction.length ? nonFaction : segs).join(" – ");
  };

  const titleNoEdition = rawTitle.replace(/\s*\[[^\]]*\]\s*$/, "").trim();
  // <h1> in older editions trails a "[ Chapter: … Detachment: … ]" filter blob and
  // newlines after the name — cut at the first bracket/newline before parsing.
  const h1Text = $("h1").first().text().split(/[[\n\r\t]/)[0].replace(/\s+/g, " ").trim();

  let name = pickUnitSegment(titleNoEdition);
  if (!name || (factionKey && normName(name) === factionKey)) {
    name = pickUnitSegment(h1Text) || name;
  }
  name = name || rawTitle || "Unknown Unit";

  // Core stats. Every datasheet has at least one `.dsProfileBaseWrap`; a
  // datasheet with multiple model types (Ork Boyz: "Boy" + "Nob") has one
  // per profile, sharing weapons/composition/points. Only the first wrap
  // carries `.dsCharName` labels — later ones reuse them positionally (the
  // page renders one shared header row above the stacked value rows).
  // 11e markup upper-cases the labels ("SV", "LD"); older data used "Sv"/"Ld" —
  // canonicalise so downstream lookups are stable either way.
  const STAT_KEY: Record<string, string> = {
    m: "M", t: "T", sv: "Sv", w: "W", ld: "Ld", oc: "OC",
  };
  let labelOrder: string[] = [];
  const model_profiles: ModelProfile[] = [];
  $(".dsProfileBaseWrap").each((_, wrapEl) => {
    const $wrap = $(wrapEl);
    const names = $wrap.find(".dsCharName").map((_, el) => $(el).text().trim()).get();
    if (names.length > 0) labelOrder = names.map((n) => STAT_KEY[n.toLowerCase()] ?? n);
    const values = $wrap.find(".dsCharValue").map((_, el) => $(el).text().trim()).get();
    const row: Record<string, string> = {};
    labelOrder.forEach((key, i) => { if (values[i]) row[key] = values[i]; });
    // Base size markup differs by layout: a multi-profile datasheet (Ork
    // Boyz) prints one `.dsModelBase` per profile, inside its own wrap; a
    // single-profile datasheet prints one page-level `.dsModelBase2` in the
    // header instead, outside any wrap — the two classes are mutually
    // exclusive, so falling back to the page-level one is unambiguous here
    // (there's only the one profile to attach it to).
    const base =
      $wrap.find(".dsModelBase").first().text().trim() ||
      (model_profiles.length === 0 ? $(".dsModelBase2").first().text().trim() : "");
    model_profiles.push({
      name: $wrap.find(".dsModelName").first().text().trim() || undefined,
      base: base || undefined,
      M: row["M"] || "-",
      T: row["T"] || "-",
      Sv: row["Sv"] || "-",
      W: row["W"] || "-",
      Ld: row["Ld"] || "-",
      OC: row["OC"] || "-",
    });
  });
  const primaryProfile = model_profiles[0];

  // Invuln save
  const invuln = $(".dsCharInvulValue").first().text().trim() || undefined;

  // Weapons — ranged and melee sections live in the same <table>, separated by header tbodies.
  // We iterate all tbodies: a header tbody (contains .wTable_WEAPON) updates currentWeaponType,
  // then each .bkg tbody is one weapon parsed with that type.
  const weapons: WeaponProfile[] = [];
  $("table").each((_, table) => {
    if ($(table).find(".wTable_WEAPON").length === 0) return;
    // Enhancement pop-ups (hidden `.tooltip_templates`) carry their own weapon
    // tables, e.g. Space Marines' "Imperium's Sword" — not this unit's wargear.
    if ($(table).closest(".tooltip_templates").length > 0) return;

    let currentWeaponType: "ranged" | "melee" = "ranged";

    $(table).find("tbody").each((_, tbody) => {
      const hasSectionHeader = $(tbody).find(".wTable_WEAPON").length > 0;

      // Pure header tbody (no bkg class) — just update the active type and skip
      if (hasSectionHeader && !$(tbody).hasClass("bkg")) {
        const headerText = $(tbody).find(".wTable_WEAPON").first().text().trim().toUpperCase();
        currentWeaponType = headerText.includes("MELEE") ? "melee" : "ranged";
        return;
      }
      if (!$(tbody).hasClass("bkg")) return;

      // Weapon tbody — parse with the current type first, then check if it
      // also embeds a section header (which applies to the NEXT tbodies)
      const weaponType = currentWeaponType;
      if (hasSectionHeader) {
        const headerText = $(tbody).find(".wTable_WEAPON").first().text().trim().toUpperCase();
        currentWeaponType = headerText.includes("MELEE") ? "melee" : "ranged";
      }

      // Each stat row in the tbody is one firing profile. Single-profile weapons
      // ("Assault cannon") have one row; multi-profile weapons ("Pulse blast
      // cannon – focused" / "– dispersed") have one row per profile, each named
      // "<base> – <profile>". `.wTable2_long` rows are the wrapped-name copies and
      // rows carrying `.wTable_WEAPON` are the next section's header — skip both.
      //
      // 11th edition adds `tr.dsHunterKwRow` ("HUNTER: MONSTER/VEHICLE") just
      // before a weapon's Hunter profile (e.g. Terminator Squad's "Chainfist –
      // Hunter"), naming the targets that profile is for. It isn't a weapon:
      // carry its text onto the next profile as an ability instead.
      const allRows = $(tbody)
        .find("tr:not(.wTable2_long)")
        .filter((_, tr) => $(tr).find(".wTable_WEAPON").length === 0)
        .toArray();
      const statRows = allRows.filter((tr) => !$(tr).hasClass("dsHunterKwRow"));
      const multiProfile = statRows.length > 1;
      let pendingHunter: string | null = null;

      for (const row of allRows) {
        const $row = $(row);
        if ($row.hasClass("dsHunterKwRow")) {
          pendingHunter = $row.text().replace(/\s+/g, " ").trim().toUpperCase() || null;
          continue;
        }
        const nameCell = $row.find(".wTable2_short, td:nth-child(2)").first();
        if (nameCell.length === 0) continue;

        // Weapon special rules live in .kwb2 (10th ed.) / .kwbw (11th ed.) spans,
        // each holding one or more .kwbu word spans (e.g. "devastating" + "wounds").
        // Collect them BEFORE stripping the spans to get a clean weapon name.
        const weaponAbilities: string[] = [];
        nameCell.find(".kwb2, .kwbw").each((_, kwbEl) => {
          const words: string[] = [];
          $(kwbEl).find(".kwbu").each((_, tt) => {
            const w = $(tt).text().trim();
            if (w) words.push(w);
          });
          const keyword = (words.length > 0 ? words.join(" ") : $(kwbEl).text().trim()).toUpperCase();
          if (keyword) weaponAbilities.push(keyword);
        });

        if (pendingHunter) {
          weaponAbilities.push(pendingHunter);
          pendingHunter = null;
        }

        nameCell.find(".kwb2, .kwbw").remove();
        const rawName = nameCell.text().trim().replace(/\s+/g, " ");

        // Stat values from div.ct inside remaining tds (order: Range, A, BS/WS, S, AP, D)
        const ctDivs: string[] = [];
        $row.find("td").each((_, td) => {
          const ct = $(td).find(".ct, div").first();
          if (ct.length) {
            const val = ct.text().trim();
            if (val) ctDivs.push(val);
          }
        });

        let name = rawName;
        let profile: string | undefined;
        if (multiProfile) {
          // The separator is usually an en/em dash ("Pulse blast cannon –
          // focused"), but some datasheets (e.g. Ork Boyz's "Kombi-rokkit -
          // Busta Rokkit") use a plain hyphen instead — only when
          // space-padded, so it doesn't false-split a name that legitimately
          // contains a bare hyphen like "Kombi-rokkit" itself.
          const parts = rawName.split(/\s+[-–—]\s+/);
          if (parts.length > 1) {
            name = parts[0].trim();
            const p = parts.slice(1).join(" – ").trim();
            if (p) profile = p.charAt(0).toUpperCase() + p.slice(1);
          }
        }

        const weapon: WeaponProfile = {
          name: name || "Unknown",
          type: weaponType,
          range: ctDivs[0] || "-",
          attacks: ctDivs[1] || "-",
          bsWs: ctDivs[2] || "-",
          strength: ctDivs[3] || "-",
          ap: ctDivs[4] || "-",
          damage: ctDivs[5] || "-",
          abilities: weaponAbilities.join(", "),
          ...(profile ? { profile } : {}),
        };

        if (weapon.name && weapon.name !== "Unknown") {
          weapons.push(weapon);
        }
      }
    });
  });

  // Abilities — each .dsAbility div may contain multiple abilities separated by .dsLineHor dividers
  // Only collect from the ABILITIES section; stop when STRATAGEMS/ENHANCEMENTS header is hit
  const abilities: { name: string; description: string }[] = [];
  let pastAbilitiesSection = false;

  // Helper: parse a single ability text segment into { name, description }
  const parseAbilitySegment = (raw: string) => {
    const text = raw.replace(/\s+/g, " ").trim();
    if (!text || text.length < 3) return;
    if (/^\d/.test(text)) return;
    if (/\d+\s*models/i.test(text)) return;
    if (/this unit can be led/i.test(text)) return;
    const colonIdx = text.indexOf(":");
    if (colonIdx > 0 && colonIdx < 80) {
      const abilityName = text.substring(0, colonIdx).trim();
      if (/\d/.test(abilityName)) return;
      const desc = text.substring(colonIdx + 1).trim();
      abilities.push({ name: abilityName, description: desc });
    } else if (text.length < 120) {
      abilities.push({ name: text, description: text });
    }
  };

  $(".dsAbility, .dsHeader").each((_, el) => {
    const cls = $(el).attr("class") || "";
    if (cls.includes("dsHeader") && !cls.includes("dsAbility")) {
      const headerText = $(el).text().trim().toUpperCase();
      if (
        headerText === "STRATAGEMS" ||
        headerText === "ENHANCEMENTS" ||
        headerText === "LEADER ABILITIES" ||
        headerText === "UNIT COMPOSITION"
      ) {
        pastAbilitiesSection = true;
      }
      return;
    }
    if (pastAbilitiesSection) return;

    // Split this ability div on .dsLineHor dividers — each segment is a separate ability
    const segments: string[] = [];
    let current = "";
    $(el).contents().each((_, node) => {
      const nodeEl = node as AnyNode;
      if (nodeEl.type === "tag" && $(nodeEl as Parameters<typeof $>[0]).hasClass("dsLineHor")) {
        segments.push(current);
        current = "";
      } else {
        current += $(nodeEl as Parameters<typeof $>[0]).text();
      }
    });
    segments.push(current);

    for (const seg of segments) {
      parseAbilitySegment(seg);
    }
  });

  // Unit keywords from .ds2colKW (renamed to .ds2colKWFlat at some point —
  // support both so a future rename doesn't silently zero out every unit's
  // keywords again). Wahapedia separates them with ";" (older markup used
  // ","), multi-word keywords kept whole.
  const keywords: string[] = [];
  const kwBlock = $(".ds2colKW, .ds2colKWFlat");
  if (kwBlock.length) {
    const rawKwText = kwBlock.text().replace(/\s+/g, " ").trim();
    const factionSplit = rawKwText.split(/FACTION\s+KEYWORDS\s*:/i);
    const unitSection = (factionSplit[0] || "").replace(/^KEYWORDS\s*:\s*/i, "").trim();
    const factionSection = (factionSplit[1] || "").trim();
    const parseSection = (text: string) =>
      text
        .split(/[;,]/)
        .map((t) => t.trim().replace(/\s+/g, " ").toUpperCase())
        .filter((t) => t.length > 0 && t.length < 60 && !/KEYWORDS/i.test(t));
    keywords.push(...parseSection(unitSection), ...parseSection(factionSection));
  }

  // Wargear options — the "WARGEAR OPTIONS" dsHeader is followed by a
  // `.dsWargearOptionsList` wrapper div holding the `<ul>` (and any
  // `.dsOptionsComment` footnote) — the UL is no longer a direct sibling of
  // the header itself.
  const wargear_options: string[] = [];
  $(".dsHeader").each((_, el) => {
    if ($(el).text().trim().toUpperCase() !== "WARGEAR OPTIONS") return;
    // Fall back to a bare `<ul>` sibling for any page not yet on the newer
    // markup — same defensive pattern as the .ds2colKW/.ds2colKWFlat rename.
    const wrapper = $(el).next(".dsWargearOptionsList");
    const ul = wrapper.length ? wrapper.find("ul").first() : $(el).next("ul");
    if (!ul.length) return;

    // Recursively flatten nested lists, preserving indent context
    const parseUl = (ulEl: ReturnType<typeof $>, depth: number) => {
      ulEl.children("li").each((_, li) => {
        const $li = $(li);
        const directText = $li.clone().children("ul, ol").remove().end().text().trim().replace(/\s+/g, " ");
        if (directText) {
          wargear_options.push(`${"  ".repeat(depth)}${depth > 0 ? "• " : ""}${directText}`);
        }
        $li.children("ul, ol").each((_, nested) => parseUl($(nested), depth + 1));
      });
    };
    parseUl(ul, 0);

    // Footnotes in .dsOptionsComment
    const footnoteEl = wrapper.length ? wrapper.find(".dsOptionsComment").first() : $(el).nextAll(".dsOptionsComment").first();
    const footnote = footnoteEl.text().trim().replace(/\s+/g, " ");
    if (footnote) wargear_options.push(footnote);
  });

  // Unit composition — the `.dsHeader` "UNIT COMPOSITION" is followed by a
  // `.dsAbility` holding one `<ul class="dsUl"><li>N ModelName</li></ul>` per
  // line and one or more "This/Every <model-type> is/are equipped with: a;
  // b; 2 c; …" sentences — a mixed-profile unit (e.g. Ork Boyz: Nob + Boy)
  // has a separate sentence per model type, joined by `<br><br>` rather than
  // a space, so `<br>` has to become a space before extracting text or the
  // sentences run together with no separator at all ("…skorcha.Every Boy…").
  let unit_composition: string | undefined;
  let composition_groups: CompositionGroup[] | undefined;
  let equipped_with: string | undefined;
  let default_equipment: { weapon: string; count: number }[] | undefined;
  $(".dsHeader").each((_, el) => {
    if ($(el).text().trim().toUpperCase() !== "UNIT COMPOSITION") return;
    const $first = $(el).nextAll(".dsAbility").first();
    if ($first.length === 0) return;

    const lines = $first
      .find("ul.dsUl li")
      .map((_, li) => $(li).text().replace(/\s+/g, " ").trim())
      .get()
      .filter(Boolean);
    if (lines.length > 0) unit_composition = lines.join(" · ");

    // Parse each line into {min,max,label}, e.g. "1-2 Nob models" ->
    // {min:1,max:2,label:"Nob"}, "10 Guardian Defenders" -> {min:10,max:10,
    // label:"Guardian Defenders"} (some datasheets' lines are already a
    // plural unit name with no trailing "model(s)" word).
    const groups: CompositionGroup[] = [];
    for (const line of lines) {
      const m = line.match(/^(\d+)(?:\s*-\s*(\d+))?\s+(.+)$/);
      if (!m) continue;
      const min = parseInt(m[1], 10);
      const max = m[2] ? parseInt(m[2], 10) : min;
      const label = m[3].replace(/\s+models?$/i, "").trim();
      if (label) groups.push({ min, max, label });
    }
    if (groups.length > 0) composition_groups = groups;

    const $equipClone = $first.clone();
    $equipClone.find("ul.dsUl").remove();
    $equipClone.find("br").replaceWith(" ");
    const equipText = $equipClone.text().replace(/\s+/g, " ").trim();

    // One lead-in per model type — "every Nob is equipped with: …" and
    // "every Boy is equipped with: …" both match, not just the first. The
    // subject between the leading determiner and "is/are equipped with:" is
    // usually "model" (single-profile units) but can be a specific profile
    // name instead — and that determiner isn't always "this"/"every":
    // Warbikers' own page reads "The Biker Nob is equipped with: …", which
    // an earlier this/every-only pattern silently dropped.
    //
    // Found via index-scan (not matchAll-with-trailing-period) because the
    // item list isn't reliably terminated by a period — Defiler's page reads
    // "This model is equipped with: 1 Hades battle cannon; …; 1 shearing
    // claws" with NO trailing period before the section ends, confirmed
    // byte-for-byte live, which silently failed a regex requiring one and
    // dropped the Defiler's entire starting loadout. Each lead-in's item
    // list runs from its own end to the start of the next lead-in (or end of
    // text), with an optional trailing period trimmed — correct whether or
    // not Wahapedia included one, and unaffected when multiple sentences
    // exist (each bounded by the next lead-in, not a shared period scan).
    const leadRx = /(?:this|every|the|each)\s+[a-z0-9'’\-\s]+?\s+(?:is|are)\s+equipped\s+with:/gi;
    const leadIns: { leadStart: number; bodyStart: number; lead: string }[] = [];
    let lm: RegExpExecArray | null;
    while ((lm = leadRx.exec(equipText)) !== null) {
      leadIns.push({ leadStart: lm.index, bodyStart: lm.index + lm[0].length, lead: lm[0] });
    }
    const equipSentences: string[] = [];
    const items: { weapon: string; count: number }[] = [];
    for (let i = 0; i < leadIns.length; i++) {
      const bodyEnd = leadIns[i + 1]?.leadStart ?? equipText.length;
      const body = equipText.slice(leadIns[i].bodyStart, bodyEnd).trim().replace(/\.\s*$/, "");
      if (!body) continue;
      equipSentences.push(`${leadIns[i].lead} ${body}.`);
      for (const raw of body.split(";")) {
        const t = raw.trim().replace(/\.$/, "");
        if (!t) continue;
        const mm = t.match(/^(\d+)\s+(.+)$/);
        items.push({ weapon: (mm ? mm[2] : t).trim(), count: mm ? parseInt(mm[1], 10) : 1 });
      }
    }
    if (equipSentences.length > 0) equipped_with = equipSentences.join(" ");
    if (items.length > 0) default_equipment = items;
  });

  // "DAMAGED: N-M WOUNDS REMAINING" — a `.dsHeader` whose text starts DAMAGED,
  // followed by a `.dsAbility` describing the penalty.
  let damaged: { threshold: string; effect: string } | undefined;
  $(".dsHeader").each((_, el) => {
    const h = $(el).text().replace(/\s+/g, " ").trim();
    const m = h.match(/^DAMAGED\s*:?\s*(.+)$/i);
    if (!m) return;
    const effect = $(el).nextAll(".dsAbility").first().text().replace(/\s+/g, " ").trim();
    if (effect) damaged = { threshold: m[1].trim(), effect };
  });

  // TRANSPORT: a `.dsHeader` whose text is exactly "TRANSPORT", followed by a
  // `.dsAbility` with the capacity sentence, e.g. "This model has a transport
  // capacity of 12 T'AU EMPIRE INFANTRY models. It cannot transport…". Only
  // present on datasheets with the TRANSPORT keyword.
  let transport_capacity: string | undefined;
  $(".dsHeader").each((_, el) => {
    if ($(el).text().trim().toUpperCase() !== "TRANSPORT") return;
    const text = $(el).nextAll(".dsAbility").first().text().replace(/\s+/g, " ").trim();
    if (text) transport_capacity = text;
  });

  // LEADER or SUPPORT: "This model can be attached to the following units:
  // …", one <li> per eligible unit (name wrapped in keyword spans, so text()
  // per-<li> keeps the spacing clean). Skip Legends-only entries — not
  // matched-play legal. 11th edition split the old single "Leader" core
  // ability into Leader (can attach to a Bodyguard unit, or stand alone) and
  // Support (can attach, but cannot be fielded unattached) — both use this
  // exact same attach-list block, just under a differently-worded header
  // ("LEADER" vs "SUPPORT"), so both need to be recognized here or every
  // Support character (Apothecary, Ancient, most Lieutenants, …) silently
  // loses its attach-list entirely.
  let leader_units: string[] | undefined;
  $(".dsHeader").each((_, el) => {
    const headerText = $(el).text().replace(/\s+/g, " ").trim().toUpperCase();
    if (headerText !== "LEADER" && headerText !== "SUPPORT") return;
    const names = $(el)
      .nextAll(".dsAbility")
      .first()
      .find("li")
      .filter((_, li) => !$(li).hasClass("sLegendary"))
      .map((_, li) => $(li).text().replace(/\s+/g, " ").trim())
      .get()
      .filter(Boolean);
    if (names.length > 0) leader_units = names;
  });

  // .dsCoreArmy summary table — can hold up to two independent rows, each
  // with its own label (confirmed live on Ahriman, who has both at once):
  //   CORE ABILITIES  ->  "Leader" / "Support" / "Deadly Demise D3,
  //                       Firing Deck 2" / any other core-rule keyword(s),
  //                       comma-separated when more than one applies.
  //   ARMY RULES      ->  which faction-wide Army Rule (see armyRuleName
  //                       above) this specific unit has access to, e.g.
  //                       "Cabal of Sorcerers" or, for a unit that only
  //                       grants it through one embedded model, "Cabal of
  //                       Sorcerers (Aspiring Sorcerer only)" — confirmed
  //                       live on Rubric Marines/Khorne Berzerkers, whose
  //                       row is labeled ARMY RULES, never CORE ABILITIES.
  // Previously this only matched the literal label "CORE ABILITIES" (ARMY
  // RULES was never checked at all) and only grepped the value for
  // Leader/Support, discarding every other token despite this file's own
  // prior comment admitting the value can be multi-token (e.g. "Deep
  // Strike, Leader") — and the whole block was skipped for any unit with no
  // attach-list, which silently dropped e.g. a vehicle's Deadly Demise.
  let attach_type: "leader" | "support" | undefined;
  let core_abilities: string | undefined;
  let army_rules: string | undefined;
  $(".dsCoreArmyLabel").each((_, el) => {
    const label = $(el).text().trim().toUpperCase();
    const valueText = $(el).next(".dsCoreArmyValue").text().replace(/\s+/g, " ").trim();
    if (!valueText) return;
    if (label === "CORE ABILITIES") {
      const upper = valueText.toUpperCase();
      if (upper.includes("SUPPORT")) attach_type = "support";
      else if (upper.includes("LEADER")) attach_type = "leader";
      // Keep every comma-separated token that isn't just the bare Leader/
      // Support marker — that's already shown via the dedicated Leader/
      // Support UI block; anything else here had nowhere else to go before.
      const extras = valueText.split(",").map((s) => s.trim()).filter((s) => s && !/^(leader|support)$/i.test(s));
      if (extras.length > 0) core_abilities = extras.join(", ");
    } else if (label === "ARMY RULES") {
      army_rules = valueText;
    }
  });

  // Points table: find the table containing .PriceTag cells and parse all rows,
  // e.g. "5 models → 170", "10 models → 340". Some datasheets (e.g. Allarus
  // Custodians) bake a copy-based pricing tier directly into this table via a
  // `td.dsUnitCostHeader` row ("YOUR 1ST TO 2ND UNITS COST" / "YOUR 3RD + UNIT
  // COSTS") — same idea as the Munitorum Field Manual's per-copy tiers. Split
  // on those headers into buckets; if more than one bucket turns up, expose it
  // as `mfm_tiers` (same shape `resolveUnitPoints` already understands) rather
  // than flattening every tier's sizes into one `points_table`, which would
  // otherwise surface as duplicate/inflated unit-size options in the builder.
  //
  // Space Marines pages repeat the header and every row once per Chapter
  // (`tr[data-f="CH:<n>"]`, same prices), which used to leave an empty first
  // bucket and wipe points_table (e.g. Stormtalon Gunship). Buckets are keyed
  // by label so a repeated header reuses its bucket, a size already priced in
  // a bucket is skipped, and empty buckets are dropped.
  const tierBuckets: { label: string; entries: PointsEntry[] }[] = [];
  let currentBucket: { label: string; entries: PointsEntry[] } | null = null;
  $("table").each((_, table) => {
    if ($(table).find(".PriceTag").length === 0) return;
    // The same table can carry a "WARGEAR OPTIONS" header followed by costed
    // upgrade rows ("per 'ard case → 15") — those aren't unit sizes, so stop
    // collecting once a non-cost header appears.
    let stopped = false;
    $(table).find("tr").each((_, row) => {
      if (stopped) return;
      const header = $(row).find("td.dsUnitCostHeader");
      if (header.length > 0) {
        // Imperial Agents price each size twice, under context headers
        // ("AGENTS OF THE IMPERIUM Detachment" / "Assigned Agent") that aren't
        // cost labels — skip them rather than stopping; the first context's
        // prices win (see the per-size check below).
        if (header.find(".dsHeaderAoI").length > 0) return;
        const label = header.text().replace(/\s+/g, " ").trim();
        if (!/units?\s+costs?/i.test(label)) {
          stopped = true;
          return;
        }
        currentBucket = tierBuckets.find((b) => b.label === label) ?? null;
        if (!currentBucket) {
          currentBucket = { label, entries: [] };
          tierBuckets.push(currentBucket);
        }
        return;
      }
      const cells = $(row).find("td");
      if (cells.length < 2) return;
      const modelText = $(cells[0]).text().trim();
      const pointsText = $(cells[1]).find(".PriceTag").text().trim();
      const modelMatch = modelText.match(/(\d+)/);
      const pts = parseInt(pointsText, 10);
      if (!modelMatch || isNaN(pts) || pts <= 0) return;
      if (!currentBucket) {
        currentBucket = { label: "", entries: [] };
        tierBuckets.push(currentBucket);
      }
      const models = parseInt(modelMatch[1], 10);
      // First price per size wins: a few datasheets (mostly Imperial Agents)
      // price the same size differently per filter variant.
      if (currentBucket.entries.some((e) => e.models === models)) return;
      currentBucket.entries.push({ models, points: pts });
    });
  });

  const filledBuckets = tierBuckets.filter((b) => b.entries.length > 0);
  const points_table: PointsEntry[] = filledBuckets[0]?.entries ?? [];
  const wahapediaTiers: MFMPricingTier[] | undefined =
    filledBuckets.length > 1
      ? filledBuckets.map((b) => ({ label: b.label, ...parseTier(b.label), entries: b.entries }))
      : undefined;

  // Derive points per model from the smallest increment in the table
  let points_per_model: number | undefined;
  if (points_table.length > 0) {
    // Sort by model count and use first entry (minimum unit size)
    const sorted = [...points_table].sort((a, b) => a.models - b.models);
    const min = sorted[0];
    points_per_model = Math.round(min.points / min.models);
  }

  return {
    name,
    faction,
    M: primaryProfile?.M || "-",
    T: primaryProfile?.T || "-",
    Sv: primaryProfile?.Sv || "-",
    W: primaryProfile?.W || "-",
    Ld: primaryProfile?.Ld || "-",
    OC: primaryProfile?.OC || "-",
    // Only surface this when the datasheet genuinely has more than one model
    // type — keeps stats_json unchanged (and everything that already reads
    // the flat M/T/Sv/W/Ld/OC above unaffected) for the vast majority of units.
    // Always populated (length 1 for the common single-profile case) so
    // every unit's base size is available — used by the battle simulator's
    // spatial board to draw models to scale. Display code that only cares
    // about *multiple* model types (StatBlock, export) already gates on
    // `.length > 1`, so this doesn't change what's shown there.
    model_profiles: model_profiles.length > 0 ? model_profiles : undefined,
    invuln,
    keywords,
    abilities,
    weapons,
    wargear_options,
    unit_composition,
    composition_groups,
    equipped_with,
    default_equipment,
    damaged,
    transport_capacity,
    leader_units,
    attach_type,
    core_abilities,
    army_rules,
    points_per_model,
    points_table,
    // Best-effort — buildUnitStats() overwrites this with the Munitorum Field
    // Manual's own tiers when it can find a match there.
    mfm_tiers: wahapediaTiers,
  };
}

// ─── Faction / detachment / core stratagem scraping (11th edition) ───────────
// Faction pages and the core rules page render stratagems with the same `.str11Wrap`
// widget: `.str11Name` / `.str11CP` / `.str11Type` ("<Detachment> – <Type> Stratagem",
// or exactly "Core Stratagem") / `.str11Legend` (flavor) / `.str11Text` (WHEN/TARGET/
// EFFECT/RESTRICTIONS). Detachment headers look like:
//   [<div class="H2Unique">UNIQUE: <span>...</span>TAG</div>]
//   <h2 class="outline_header">Name<span class="dpPts"><img title="Force Disposition: X" ...>NDP</span></h2>

export interface Enhancement {
  name: string;
  points: number;
  description: string;
  /**
   * The leading "<X> model only." / "<X> unit only." restriction clause, e.g.
   * "ORKS", "Infantry Warboss", "RANGERS/SHROUD RUNNERS", "Autarch or Autarch
   * Wayleaper". Most enhancements restrict to a CHARACTER bearer, but some
   * detachments (Aeldari Corsairs' Rangers, Orks' Deffkilla Wartrike, …) grant
   * one to a specific non-CHARACTER unit/model instead — undefined when the
   * text didn't match the usual pattern (assume CHARACTER-only then).
   */
  eligibility?: string;
  /** "model" = applies to a CHARACTER bearer; "unit" = applies army-wide to the named unit. */
  eligibilityScope?: "model" | "unit";
}

// Pull the leading "<X> model only."/"<X> unit only." restriction clause off
// an enhancement's rules text, e.g. "Deffkilla Wartrike model only. Each
// time…" → { eligibility: "Deffkilla Wartrike", eligibilityScope: "model" }.
function parseEnhancementEligibility(
  description: string
): Pick<Enhancement, "eligibility" | "eligibilityScope"> {
  const m = description.match(/^(.+?)\s+(model|unit)\s+only\b/i);
  if (!m) return {};
  return { eligibility: m[1].trim(), eligibilityScope: m[2].toLowerCase() as "model" | "unit" };
}

export interface DetachmentData {
  name: string;
  dpCost: number;
  uniqueTag: string | null;
  forceDisposition: string | null;
  ruleName: string;
  ruleText: string;
  enhancements: Enhancement[];
  stratagems: Stratagem[];
}

export interface FactionScrapeResult {
  armyRuleName: string;
  armyRuleText: string;
  detachments: DetachmentData[];
}

async function fetchWahapediaHtml(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.5",
      Connection: "keep-alive",
    },
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
  }
  return response.text();
}

function parseStratagemCards($: ReturnType<typeof cheerio.load>): Stratagem[] {
  const stratagems: Stratagem[] = [];

  $(".str11Wrap").each((_, el) => {
    const $el = $(el);
    const nameEl = $el.find(".str11Name").first().clone();
    nameEl.find(".h_number").remove();
    const name = nameEl.text().trim();
    if (!name) return;

    const type = $el.find(".str11Type").first().text().trim();
    if (!type) return; // not a stratagem card (e.g. move-type reference boxes reuse this widget)

    const cp = $el.find(".str11CP").first().text().trim();
    const legend = $el.find(".str11Legend").first().text().trim();

    const fullText = $el.find(".str11Text").first().text().replace(/\s+/g, " ").trim();
    const extract = (label: string) => {
      const rx = new RegExp(`${label}:\\s*(.+?)(?=(?:WHEN|TARGET|EFFECT|RESTRICTIONS):|$)`, "s");
      return fullText.match(rx)?.[1]?.trim() || "";
    };

    stratagems.push({
      name,
      cp: cp || "?CP",
      type,
      legend,
      when: extract("WHEN"),
      target: extract("TARGET"),
      effect: extract("EFFECT"),
      restrictions: extract("RESTRICTIONS") || undefined,
    });
  });

  return stratagems;
}

// ─── Wahapedia CSV data export ────────────────────────────────────────────────
// wahapedia.ru/wh40k11ed/<Name>.csv — the official structured data export (pipe-
// delimited, one row per line). More reliable than scraping the rendered faction
// page for stratagem/enhancement text (the rendered page has been observed to
// silently serve incomplete content for some detachments), but it lags behind on
// brand-new content and doesn't carry the 11th-edition DP cost / unique tag
// fields, so it's used to enrich — not replace — the HTML-derived detachment list.

// Wahapedia separates paragraphs within a rule/enhancement/stratagem
// description with a bare "<br><br>" sequence rather than wrapping each in
// its own <p> (and a few rules — e.g. Space Marines' Combat Doctrines —
// embed a <table>/<tr>/<div> per sub-section instead). Plain cheerio .text()
// drops tags (and any implied breaks with them), running everything into one
// line. Insert a newline before block-level tags and after </p> before
// stripping tags, then collapse horizontal whitespace and cap blank-line
// runs at one, without touching the intentional breaks.
function htmlToPlainText(html: string): string {
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p\s*>/gi, "\n\n")
    .replace(/<(?:div|table|tr|h[1-6])[ >]/gi, (m) => `\n\n${m}`)
    // A heading's text runs straight into what follows it (e.g. Space
    // Marines' "<h4>ASSAULT DOCTRINE</h4>When this unit…").
    .replace(/<\/h[1-6]\s*>/gi, (m) => `${m}\n`)
    .replace(/<li[ >]/gi, (m) => `\n• ${m}`)
    .replace(/<\/[ou]l\s*>/gi, "\n\n");
  return cheerio
    .load(withBreaks)
    .text()
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseWahapediaCsv(text: string): Record<string, string>[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length < 2) return [];
  const headers = lines[0].split("|").map((h) => h.trim()).filter((h) => h.length > 0);

  return lines.slice(1).map((line) => {
    let fields = line.split("|");
    if (fields[fields.length - 1] === "") fields = fields.slice(0, -1);
    // A literal "|" inside a text field (rare) produces extra columns — fold the
    // overflow back into the last column rather than misaligning every field after it.
    if (fields.length > headers.length) {
      fields = [...fields.slice(0, headers.length - 1), fields.slice(headers.length - 1).join("|")];
    }
    const row: Record<string, string> = {};
    headers.forEach((h, i) => { row[h] = (fields[i] ?? "").trim(); });
    return row;
  });
}

export async function fetchWahapediaCsv(filename: string): Promise<Record<string, string>[]> {
  const response = await fetch(`https://wahapedia.ru/wh40k11ed/${filename}.csv`, {
    headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36" },
  });
  if (!response.ok) throw new Error(`Failed to fetch ${filename}.csv: ${response.status}`);
  return parseWahapediaCsv(await response.text());
}

// Builds a Stratagem from a Stratagems.csv row. `type` is stored as
// "<Detachment or Core> – <Subtype> Stratagem" — everything after the first
// dash is the part we display; for rows with no dash the whole thing is kept.
function buildStratagemFromCsvRow(row: Record<string, string>): Stratagem {
  const plainDescription = htmlToPlainText(row.description ?? "");
  const extract = (label: string) => {
    const rx = new RegExp(`${label}:\\s*(.+?)(?=(?:WHEN|TARGET|EFFECT|RESTRICTIONS):|$)`, "s");
    return plainDescription.match(rx)?.[1]?.trim() || "";
  };
  const dashIdx = row.type.indexOf("–");
  const type = (dashIdx >= 0 ? row.type.slice(dashIdx + 1) : row.type).replace(/\s+Stratagem$/i, "").trim();

  return {
    name: row.name,
    cp: row.cp_cost ? `${row.cp_cost}CP` : "?CP",
    type,
    legend: htmlToPlainText(row.legend ?? ""),
    when: extract("WHEN"),
    target: extract("TARGET"),
    effect: extract("EFFECT"),
    restrictions: extract("RESTRICTIONS") || undefined,
  };
}

interface FactionCsvBundle {
  code: string;
  abilities: Record<string, string>[];
  enhancements: Record<string, string>[];
  stratagems: Record<string, string>[];
}

export interface WahapediaCsvExports {
  factions: Record<string, string>[];
  abilities: Record<string, string>[];
  enhancements: Record<string, string>[];
  stratagems: Record<string, string>[];
}

// The four faction-data CSVs, fetched together. Pass the result into
// scrapeWahapediaFaction() when syncing many factions to avoid re-downloading
// these (identical for every faction) each time.
export async function fetchAllFactionCsvs(): Promise<WahapediaCsvExports> {
  const [factions, abilities, enhancements, stratagems] = await Promise.all([
    fetchWahapediaCsv("Factions"),
    fetchWahapediaCsv("Detachment_abilities"),
    fetchWahapediaCsv("Enhancements"),
    fetchWahapediaCsv("Stratagems"),
  ]);
  return { factions, abilities, enhancements, stratagems };
}

// Looks up this faction's short Wahapedia code (e.g. "TAU") by fuzzy-matching
// its display name against Factions.csv, then returns just that faction's rows
// from the detachment-ability/enhancement/stratagem exports. Returns null if the
// export doesn't have a matching faction (e.g. a brand-new or misnamed faction) —
// callers should fall back to HTML-derived data in that case.
async function fetchFactionCsvBundle(
  factionName: string,
  prefetched?: WahapediaCsvExports
): Promise<FactionCsvBundle | null> {
  const { factions, abilities, enhancements, stratagems } = prefetched ?? (await fetchAllFactionCsvs());

  const target = normalizeFactionName(factionName);
  const faction = factions.find((f) => normalizeFactionName(f.name) === target);
  if (!faction) return null;

  const code = faction.id;
  return {
    code,
    abilities: abilities.filter((r) => r.faction_id === code),
    enhancements: enhancements.filter((r) => r.faction_id === code),
    stratagems: stratagems.filter((r) => r.faction_id === code),
  };
}

export interface CatalogUnit {
  /** Wahapedia datasheet id (stable key). */
  id: string;
  name: string;
  faction: string;
  wahapedia_url: string;
  legend: string;
  /** Publication this datasheet comes from, e.g. "Black Templars" — only used
   *  to disambiguate a same-name collision within a faction (see below). */
  source?: string;
  /** Fingerprint of the datasheet's rules content in the export; changes when
   *  Wahapedia revises the datasheet, even at the same URL. */
  content_hash: string;
}

// The full "every unit in the game" list, from Wahapedia's Datasheets.csv +
// Factions.csv exports. Used to let users pick a unit to add without hunting
// down its page URL themselves.
export async function fetchWahapediaCatalog(): Promise<CatalogUnit[]> {
  const [datasheets, factions, sources, ...contentFiles] = await Promise.all([
    fetchWahapediaCsv("Datasheets"),
    fetchWahapediaCsv("Factions"),
    fetchWahapediaCsv("Source"),
    // Per-datasheet rules content, fingerprinted below.
    fetchWahapediaCsv("Datasheets_models"),
    fetchWahapediaCsv("Datasheets_wargear"),
    fetchWahapediaCsv("Datasheets_abilities"),
    fetchWahapediaCsv("Datasheets_keywords"),
    fetchWahapediaCsv("Datasheets_models_cost"),
  ]);

  // One hash per datasheet over every content row that belongs to it (rows
  // sorted, so export row order doesn't matter).
  const contentRows = new Map<string, string[]>();
  for (const file of contentFiles) {
    for (const row of file) {
      const id = row.datasheet_id;
      if (!id) continue;
      const line = Object.entries(row).filter(([k]) => k !== "datasheet_id").map(([, v]) => v).join("|");
      const list = contentRows.get(id) ?? [];
      list.push(line);
      contentRows.set(id, list);
    }
  }
  const contentHash = (id: string) =>
    createHash("sha1").update((contentRows.get(id) ?? []).sort().join("\n")).digest("hex");

  const factionByCode = new Map(factions.map((f) => [f.id, f.name]));
  const sourceById = new Map(sources.map((s) => [s.id, (s.name || "").trim()]));

  const units: CatalogUnit[] = [];
  const seen = new Set<string>();
  for (const row of datasheets) {
    if (!row.id || seen.has(row.id)) continue;
    if (row.virtual === "true") continue; // combined leader+bodyguard sheets — not real entries
    const url = (row.link || "").trim();
    if (!url.includes("/factions/")) continue;
    seen.add(row.id);
    units.push({
      id: row.id,
      name: (row.name || "").trim(),
      faction: factionByCode.get(row.faction_id) ?? row.faction_id ?? "Unknown",
      wahapedia_url: url,
      legend: (row.legend || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
      source: sourceById.get(row.source_id) || undefined,
      content_hash: contentHash(row.id),
    });
  }

  // A handful of datasheets are republished with the same name under a
  // Chapter/sub-faction Faction Pack (e.g. Space Marines' "Sternguard Veteran
  // Squad" vs Black Templars' own version) — same faction, genuinely
  // different rules. Disambiguate collisions with their source so the picker
  // doesn't show two identical, unexplained entries.
  const nameCounts = new Map<string, number>();
  for (const u of units) {
    const key = `${u.faction}||${u.name}`;
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  for (const u of units) {
    const key = `${u.faction}||${u.name}`;
    if ((nameCounts.get(key) ?? 0) > 1 && u.source) {
      u.name = `${u.name} (${u.source})`;
    }
  }

  return units;
}

export async function scrapeWahapediaCoreStratagems(
  url = "https://wahapedia.ru/wh40k11ed/the-rules/core-rules/"
): Promise<Stratagem[]> {
  const normalizeKey = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]/g, "");

  // The core rules page is the authoritative list of *current* core stratagems.
  // Stratagems.csv still carries removed 10th-edition entries (Go to Ground,
  // Tank Shock, New Orders) and stale "Core – Battle Tactic" subtypes, so it's
  // only a fallback for when the page can't be fetched.
  try {
    const html = await fetchWahapediaHtml(url);
    const $ = cheerio.load(html);
    const seen = new Set<string>();
    const cards: Stratagem[] = [];
    for (const s of parseStratagemCards($)) {
      if (s.type.trim().toLowerCase() !== "core stratagem") continue;
      const key = normalizeKey(s.name);
      if (seen.has(key)) continue;
      seen.add(key);
      // 11th-ed core stratagems have no Battle Tactic / Strategic Ploy subtype;
      // "Core Stratagem" is redundant under a "Core" heading.
      cards.push({ ...s, type: "" });
    }
    if (cards.length > 0) return cards;
  } catch {
    // fall through to the CSV
  }

  const rows = await fetchWahapediaCsv("Stratagems");
  const core = rows.filter((r) => (r.type.split("–")[0] ?? "").trim().toLowerCase().startsWith("core"));

  const RENAMED_TO_CURRENT: Record<string, string> = { GRENADE: "EXPLOSIVES" };
  const currentNames = new Set(core.map((r) => normalizeKey(r.name)));
  const deduped = core.filter((r) => {
    const renamedTo = RENAMED_TO_CURRENT[r.name.toUpperCase()];
    return !(renamedTo && currentNames.has(normalizeKey(renamedTo)));
  });

  const byKey = new Map<string, Record<string, string>>();
  for (const r of deduped) {
    const key = normalizeKey(r.name);
    const existing = byKey.get(key);
    if (!existing || (!existing.type.includes("–") && r.type.includes("–"))) {
      byKey.set(key, r);
    }
  }
  return [...byKey.values()].map(buildStratagemFromCsvRow);
}

export async function scrapeWahapediaFaction(
  url: string,
  factionName: string,
  prefetchedCsvs?: WahapediaCsvExports
): Promise<FactionScrapeResult> {
  const [html, csv] = await Promise.all([
    fetchWahapediaHtml(url),
    fetchFactionCsvBundle(factionName, prefetchedCsvs).catch(() => null),
  ]);

  // Wahapedia's detachment `<h2>` tags carry an `id="<Name>"` attribute alongside
  // `class="outline_header"` (order not guaranteed) — matched generically rather than
  // assuming `class` is the only/first attribute, since that assumption has silently
  // broken this regex once already when Wahapedia added the id attribute.
  //
  // A detachment with a single Force Disposition renders `<img title="Force
  // Disposition: X" ...>` directly inside `.dpPts`. One with two or more (e.g.
  // Gladius Task Force: "Take and Hold; Priority Assets") instead wraps every
  // `<img>` in a `<span class="dpFDGroup" title="Force Disposition: X; Y">` —
  // a different shape the original regex never matched, silently dropping
  // every multi-disposition detachment (confirmed: Gladius Task Force,
  // Angelic Inheritors, Blade of Ultramar, Black Spear Task Force all
  // vanished this way). Matched as two alternatives sharing one capture slot.
  const headerRx =
    /(?:<div class="H2Unique">UNIQUE:\s*(?:<[^>]+>)*([^<]+?)(?:<\/[^>]+>)*<\/div>)?<h2[^>]*class="outline_header"[^>]*>(?:<img[^>]*>)?([^<]+)<span class="dpPts">(?:<span class="dpFDGroup" title="Force Disposition:\s*([^"]*)"[^>]*>(?:<img[^>]*>)*<\/span>|<img title="Force Disposition:\s*([^"]*)"[^>]*>)(\d+)DP<\/span><\/h2>/g;

  const headers: {
    index: number;
    length: number;
    name: string;
    dpCost: number;
    uniqueTag: string | null;
    forceDisposition: string | null;
  }[] = [];
  let match: RegExpExecArray | null;
  while ((match = headerRx.exec(html)) !== null) {
    const forceDisposition = match[3] ?? match[4] ?? null;
    headers.push({
      index: match.index,
      length: match[0].length,
      name: match[2].trim(),
      dpCost: parseInt(match[5], 10) || 1,
      uniqueTag: match[1] ? match[1].trim() : null,
      forceDisposition: forceDisposition ? forceDisposition.trim() : null,
    });
  }

  // Army Rule (e.g. T'au's "For the Greater Good") — a single faction-wide rule that
  // applies regardless of which detachment(s) are selected, rendered under an
  // `<h2 id="Army-Rules">` heading just before the first detachment on the page.
  //
  // Some factions (every Chaos Space Marines "legion" — Thousand Sons, World
  // Eaters, …) show a SECOND `.padHeader` block in this same window: a short
  // "Pact of X" disclaimer ("you cannot select <X> as your Army Faction"),
  // not the real army rule. Its position relative to the real rule isn't
  // consistent — Thousand Sons has the real rule (Cabal of Sorcerers) first
  // and the disclaimer (Pact of Sorcery) second; World Eaters has the
  // disclaimer (Pact of Blood) first and the real rule (Blessings of Khorne)
  // second — confirmed live on both pages. Taking `.first()` unconditionally
  // (as this used to) picks the wrong block for World Eaters. Scan every
  // `.padHeader` in the window and skip whichever one's own body is that
  // fixed disclaimer sentence, rather than assuming position.
  //
  // Death Guard's real rule (Nurgle's Gift) isn't an `h3.padHeader` at all —
  // it's an `<h2 class="hdrNoColor">`, with only the Pact of Decay disclaimer
  // as a `.padHeader` — so both heading shapes count as candidates. Matching
  // only `.padHeader` left the disclaimer as the sole candidate and the
  // fallback stored it as the army rule.
  let armyRuleName = "";
  let armyRuleText = "";
  const armyRulesIdx = html.indexOf('<h2 id="Army-Rules"');
  if (armyRulesIdx !== -1) {
    const armyRulesEnd = headers.length > 0 ? headers[0].index : armyRulesIdx + 4000;
    const windowHtml = html.slice(armyRulesIdx, armyRulesEnd);
    const padHeaderRx =
      /<h([23])[^>]*class="[^"]*\b(?:padHeader|hdrNoColor)\b[^"]*"[^>]*>([^<]+)<\/h\1>/g;
    const candidates: { index: number; end: number; name: string }[] = [];
    let pm: RegExpExecArray | null;
    while ((pm = padHeaderRx.exec(windowHtml)) !== null) {
      candidates.push({ index: pm.index, end: pm.index + pm[0].length, name: pm[2].trim() });
    }
    const rules = candidates.map((c, i) => ({
      name: c.name,
      body: windowHtml.slice(c.end, candidates[i + 1]?.index ?? windowHtml.length),
    }));
    const chosen = rules.find((r) => !/as your Army Faction/i.test(r.body)) ?? rules[0];
    if (chosen) {
      armyRuleName = chosen.name;
      const $body = cheerio.load(`<div id="rulebody">${chosen.body}</div>`);
      $body(".ShowFluff, .faqErrataSpoiler").remove();
      armyRuleText = htmlToPlainText($body("#rulebody").html() ?? "");

      // Thousand Sons' "Channel the Warp" optional bonus die is conveyed
      // purely via icon images in the Psychic Test Sequence table (a "+"
      // icon and a d6 icon, no text equivalent) — htmlToPlainText can't
      // recover that detail since <img> tags carry no alt text on
      // Wahapedia. Spell out the one concrete effect it has, since without
      // this the text reads as a choice with no stated numeric effect.
      armyRuleText = armyRuleText.replace(
        /Channel the Warp\n\(Optional\)/,
        "Channel the Warp (Optional) — roll an additional D6"
      );

      // Death Guard's Contagion Range per battle round is likewise shown
      // only as three images (3" / 6" / 9"), leaving the sentence ending in
      // a colon with nothing after it.
      armyRuleText = armyRuleText.replace(
        /Contagion Range changes over the course of the battle:\n*/,
        "Contagion Range changes over the course of the battle:\n" +
          "1st Battle Round: 3\"\n2nd Battle Round: 6\"\n3rd Battle Round onwards: 9\"\n\n"
      );
    }
  }

  const detachments: DetachmentData[] = [];
  // Loose key for matching a stratagem's "<Detachment> – <Type> Stratagem" label
  // to a detachment header: apostrophe style ('/’) and casing ("Of"/"of") differ
  // between the two on the rendered page.
  const detKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  for (let i = 0; i < headers.length; i++) {
    const h = headers[i];
    const chunkStart = h.index + h.length;
    const chunkEnd = i + 1 < headers.length ? headers[i + 1].index : html.length;
    const $chunk = cheerio.load(html.slice(chunkStart, chunkEnd));

    // Detachment rule: first `.padHeader` heading in the chunk is the rule name;
    // its parent container holds the rule text alongside a `.ShowFluff` flavor paragraph.
    let ruleName = "";
    let ruleText = "";
    const ruleHeading = $chunk(".padHeader").first();
    if (ruleHeading.length) {
      ruleName = ruleHeading.text().trim();
      ruleText = htmlToPlainText(
        ruleHeading
          .parent()
          .clone()
          .find(".padHeader, .ShowFluff, .faqErrataSpoiler")
          .remove()
          .end()
          .html() ?? ""
      );
    }

    // Enhancements: each is a `td.td_w` with a `.EnhancementsPts` name/points line,
    // a `.ShowFluff` flavor paragraph, then the restriction/effect text.
    const enhancements: Enhancement[] = [];
    $chunk("td.td_w").each((_, td) => {
      const $td = $chunk(td);
      const items = $td.find(".EnhancementsPts li").first();
      if (items.length === 0) return;
      const spans = items.find("span");
      const name = spans.eq(0).text().trim();
      const points = parseInt(spans.eq(1).text().trim(), 10) || 0;
      if (!name) return;
      const description = $td
        .clone()
        .find(".EnhancementsPts, .ShowFluff")
        .remove()
        .end()
        .text()
        .replace(/\s+/g, " ")
        .trim();
      enhancements.push({ name, points, description, ...parseEnhancementEligibility(description) });
    });

    // Stratagems: `.str11Type` is "<Detachment Name> – <Type> Stratagem" or, for
    // narrower detachments, just "<Detachment Name> Stratagem". Attribute each card
    // to its detachment (loose name match). Cards that match no DP-costed detachment
    // are Boarding Actions / Crusade content — matched play has only Core +
    // Detachment stratagems, so drop them.
    const detachmentStratagems: Stratagem[] = [];
    const hKey = detKey(h.name);
    for (const s of parseStratagemCards($chunk)) {
      const tKey = detKey(s.type);
      const owner = headers.find((dh) => {
        const dk = detKey(dh.name);
        return tKey === dk || tKey.startsWith(`${dk} `);
      });
      if (owner && detKey(owner.name) === hKey) {
        const dashIdx = s.type.search(/\s[–—-]\s/);
        const strippedType = (dashIdx >= 0 ? s.type.slice(dashIdx + 3) : "")
          .replace(/\s+Stratagem$/i, "")
          .trim();
        detachmentStratagems.push({ ...s, type: strippedType });
      }
    }

    // Prefer the CSV data export where it has this detachment — it's been observed
    // to have more complete stratagem text than the rendered page for some
    // detachments. Fall back to what was scraped from the HTML above otherwise.
    if (csv) {
      const csvAbility = csv.abilities.find((r) => normalizeFactionName(r.detachment) === normalizeFactionName(h.name));
      if (csvAbility) {
        ruleName = csvAbility.name;
        ruleText = htmlToPlainText(csvAbility.description ?? "");
      }

      const csvEnhancements = csv.enhancements.filter((r) => normalizeFactionName(r.detachment) === normalizeFactionName(h.name));
      if (csvEnhancements.length > 0) {
        enhancements.length = 0;
        for (const r of csvEnhancements) {
          const description = htmlToPlainText(r.description ?? "");
          enhancements.push({
            name: r.name,
            points: parseInt(r.cost, 10) || 0,
            description,
            ...parseEnhancementEligibility(description),
          });
        }
      }

      const csvStratagems = csv.stratagems.filter((r) => normalizeFactionName(r.detachment) === normalizeFactionName(h.name));
      if (csvStratagems.length > 0) {
        detachmentStratagems.length = 0;
        detachmentStratagems.push(...csvStratagems.map(buildStratagemFromCsvRow));
      }
    }

    detachments.push({
      name: h.name,
      dpCost: h.dpCost,
      uniqueTag: h.uniqueTag,
      forceDisposition: h.forceDisposition,
      ruleName,
      ruleText,
      enhancements,
      stratagems: detachmentStratagems,
    });
  }

  return { armyRuleName, armyRuleText, detachments };
}
