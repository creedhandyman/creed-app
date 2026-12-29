"use client";
import TopBar from "@/components/TopBar";
import { apiFetch } from "@/lib/api";
import { useState, useRef, useEffect, useCallback } from "react";
import { supabase } from "@/lib/supabase";
import { useStore } from "@/lib/store";
import CustomerPicker from "../CustomerPicker";
import { Icon } from "../Icon";
import AiNote from "../AiNote";
import CameraModal from "../CameraModal";
import VoiceWalk, { type VoiceWalkResult, type VoiceWalkRoomStatus } from "../VoiceWalk";
import { aiParseVoiceWalkRoom } from "@/lib/parser";
import { assignPhotosOnce } from "@/lib/voicewalk-photos";
import { spokenDims } from "@/lib/voice-measure";
import { tradeConfig, resolvePrimaryTrade } from "@/lib/trades";
import VoiceWalkTip from "../VoiceWalkTip";
// Aliased: the inspection-type chip loop already uses `t` as its param name.
import { t as tr } from "@/lib/i18n";
import { useBackLayer } from "@/lib/back-layer";

/* ── Preset rooms and items ── */

/**
 * Gap-fill an empty / generic ("General") checklist with the org's
 * primary-trade checklist. Specialized trades (plumber, electrician, …) get
 * a relevant default checklist on rooms the inspection type has no preset for,
 * without ever overriding the real room presets (Kitchen, Bath, …). Handyman
 * has an empty template, so its behavior is unchanged.
 */
function applyTradeChecklist(base: string[], primaryTrade?: string | null): string[] {
  const generic = base.length === 0 || (base.length === 1 && base[0] === "General");
  if (!generic) return base;
  const tradeList = tradeConfig(resolvePrimaryTrade(primaryTrade)).checklistTemplate;
  return tradeList.length ? tradeList : base;
}
// The Move Out set doubles as the VACANT TURN (make-ready) checklist: every
// item a unit needs checked before it's rent-ready. Items start "OK", so a
// longer list costs the inspector one glance per line, not a tap — and a line
// that isn't on the list is work the quote silently misses. Appliances are
// split out (a dead dishwasher is its own line + part), and "Whole Unit"
// holds the turn tasks that belong to no single room (clean, trash-out,
// bulbs, re-key, keys). Names feed the AI parser + VoiceWalk keyword ticks
// (ITEM_KEYWORD_OVERRIDES) — keep them in English.
const BEDROOM_ITEMS = ["Flooring", "Walls/Ceiling", "Doors", "Windows/Blinds", "Closet", "Electrical/Lights", "Ceiling Fan", "Smoke Detector", "Baseboards", "Cleaning"];
const BATH_ITEMS = ["Toilet", "Sink/Vanity", "Tub/Shower", "Shower Rod/Door", "Flooring", "Walls/Ceiling", "Doors", "Mirror/Medicine Cabinet", "Towel Bar/TP Holder", "Exhaust Fan", "GFCI Outlets", "Electrical/Lights", "Caulking", "Cleaning"];
export const ROOM_PRESETS: Record<string, string[]> = {
  Kitchen: ["Sink/Faucet", "Under-Sink/Leaks", "Garbage Disposal", "Counters", "Cabinets/Drawers", "Range/Oven", "Range Hood/Microwave", "Refrigerator", "Dishwasher", "Flooring", "Walls/Ceiling", "Doors", "Windows/Blinds", "Electrical/Lights", "GFCI Outlets", "Caulking", "Cleaning"],
  "Living Room": ["Flooring", "Walls/Ceiling", "Doors", "Windows/Blinds", "Electrical/Lights", "Ceiling Fan", "Baseboards", "Cleaning"],
  "Dining Room": ["Flooring", "Walls/Ceiling", "Doors", "Windows/Blinds", "Electrical/Lights", "Ceiling Fan", "Baseboards", "Cleaning"],
  Entry: ["Flooring", "Walls/Ceiling", "Door/Lock", "Weatherstrip/Threshold", "Doorbell", "Electrical/Lights"],
  "Hallway/Stairs": ["Flooring", "Walls/Ceiling", "Electrical/Lights", "Smoke Detector", "Linen Closet", "Railings", "Baseboards"],
  "Laundry Room": ["Flooring", "Walls/Ceiling", "Washer Box/Valves", "Dryer Vent", "Cabinets", "Electrical"],
  "Bedroom 1": BEDROOM_ITEMS,
  "Bedroom 2": BEDROOM_ITEMS,
  "Bedroom 3": BEDROOM_ITEMS,
  "Bedroom 4": BEDROOM_ITEMS,
  "Bathroom 1": BATH_ITEMS,
  "Bathroom 2": BATH_ITEMS,
  "Bathroom 3": BATH_ITEMS,
  Garage: ["Door/Opener", "Opener Safety Sensors", "Flooring", "Walls", "Electrical/Lights", "Exterior Door"],
  Exterior: ["Front/Back Doors", "Windows/Screens", "Siding", "Gutters/Downspouts", "Porch/Deck", "Driveway/Walks", "Landscaping", "Trash/Debris", "Exterior Lights", "Hose Bibs", "Address Numbers/Mailbox", "Fencing", "HVAC Unit"],
  "Whole Unit": ["Utilities On (water/power/gas)", "Deep Clean", "Trash-out/Debris", "Odor/Pests", "Paint (overall)", "Blinds (overall)", "Light Bulbs", "Outlet/Switch Covers", "Door Stops", "Locks/Re-key", "Keys/Remotes"],
  Compliance: ["Water Heater", "HVAC System", "Air Filter", "Condenser Unit", "Breaker Panel", "Smoke/CO Detectors", "Fire Extinguisher", "Thermostat", "GFCI Outlets"],
};

/* Context-specific quick actions per item type */
function getPresets(itemName: string): string[] {
  const n = itemName.toLowerCase();
  // ── Fence inspection items — first, so "Pickets/Panels" doesn't hit the
  // breaker-panel chips, "Gate Posts" the door ones, etc. ──
  if (/^posts$/.test(n))
    return ["Solid", "Leaning — reset post", "Loose in ground", "Rotted at grade — replace", "Broken — replace", "Sister/brace post"];
  if (/post footings/.test(n))
    return ["Solid", "Cracked concrete", "Heaved/shifted", "No concrete — set in dirt", "Re-set in concrete"];
  if (/rails\/stringers/.test(n))
    return ["Solid", "Sagging", "Cracked — replace rail", "Loose — add bracket", "Rotted — replace"];
  if (/pickets\/panels/.test(n))
    return ["Solid", "A few loose — re-nail", "Broken pickets — replace", "Missing pickets", "Panel down — replace section", "Gaps/warped boards"];
  if (/fasteners\/brackets/.test(n))
    return ["OK", "Rusted nails/screws", "Popped nails", "Add rail brackets", "Re-fasten with screws"];
  if (/bottom rot|ground contact/.test(n))
    return ["Clear of ground", "Boards touching dirt", "Bottom rot — trim/replace", "Add rot board"];
  if (/stain\/paint\/sealer/.test(n))
    return ["Good finish", "Faded — re-stain", "Peeling paint", "Never sealed", "Pressure wash + stain"];
  if (/vegetation on fence/.test(n))
    return ["Clear", "Vines on fence", "Tree pushing fence", "Branches over fence", "Clear before work"];
  if (/gate frame|sag/.test(n))
    return ["Square", "Sagging — add anti-sag kit", "Frame racked — rebuild", "Rotted frame — replace gate"];
  if (/^hinges$/.test(n))
    return ["OK", "Loose — tighten", "Rusted", "Broken — replace hinges", "Upgrade heavy-duty"];
  if (/latch\/lock/.test(n))
    return ["Latches OK", "Won't latch — adjust", "Broken latch — replace", "Add lock/hasp", "Self-closing needed"];
  if (/gate posts/.test(n))
    return ["Solid", "Leaning — reset", "Loose", "Rotted — replace", "Add steel post"];
  if (/gate swing|clearance/.test(n))
    return ["Swings freely", "Drags on ground", "Binds on post", "Re-hang gate"];
  if (/material & style/.test(n))
    return ["Wood privacy", "Board-on-board", "Wood picket", "Chain link", "Vinyl", "Wrought iron/aluminum", "Split rail", "Cedar", "Pine (treated)"];
  if (/fence height/.test(n))
    return ["3 ft", "4 ft", "5 ft", "6 ft", "8 ft"];
  if (/fence age/.test(n))
    return ["0–5 yrs", "5–10 yrs", "10–15 yrs", "15+ yrs", "Unknown age"];
  if (/property line|survey/.test(n))
    return ["Line clear", "Ask for survey", "Shared fence — neighbor OK", "Pins found"];
  if (/utility locate|811/.test(n))
    return ["Call 811 before digging", "Locate done", "Lines marked near fence"];
  if (/permit\/hoa/.test(n))
    return ["No permit needed", "Permit required", "HOA approval needed", "Check height limit"];
  if (/equipment access/.test(n))
    return ["Easy access", "Gate too narrow for auger", "Hand dig only", "Through neighbor's yard"];
  if (/haul-away|haul away/.test(n))
    return ["No tear-out", "Tear out section", "Tear out whole fence", "Haul to dump", "Owner keeps material"];
  if (/pets\/pool/.test(n))
    return ["No pets/pool", "Dogs — keep secure", "Pool — code latch/height", "Keep gate closed during work"];
  // ── Structural / MEP items (Initial Walkthrough) ──
  // Checked BEFORE the generic repair rules so data-capture items
  // (age, capacity, material…) get fitting chips instead of
  // "Replace / Broken / Missing".
  if (/\bage\b|brand/.test(n))
    return ["0–5 yrs", "5–10 yrs", "10–15 yrs", "15+ yrs", "Unknown age"];
  if (/capacity/.test(n))
    return ["Undersized", "Adequate", "Upgrade recommended"];
  if (/crack/.test(n))
    return ["Hairline cracks", "Major cracking", "Seal & monitor", "Needs structural eval"];
  if (/settling|movement/.test(n))
    return ["Minor settling", "Uneven floors", "Doors sticking", "Monitor over time"];
  if (/moisture|intrusion/.test(n))
    return ["Signs of moisture", "Active water intrusion", "Efflorescence", "Seal needed"];
  if (/pooling|standing water/.test(n))
    return ["Pooling at foundation", "Add downspout extension", "Regrade needed"];
  if (/grade|grading|slope/.test(n))
    return ["Slopes away OK", "Slopes toward house", "Regrade needed"];
  if (/shingle/.test(n))
    return ["Missing shingles", "Curling/lifting", "Patch section", "Full replacement soon"];
  if (/flashing/.test(n))
    return ["Re-seal flashing", "Replace flashing", "Rusted"];
  if (/sagging/.test(n))
    return ["No sag", "Visible sag", "Needs framing eval"];
  if (/gutter attached/.test(n))
    return ["Attached OK", "Pulling away", "Re-secure needed"];
  if (/downspout extension/.test(n))
    return ["Extensions present", "Add extensions", "Damaged"];
  if (/double.?tap/.test(n))
    return ["None found", "Double-tap present", "Pigtail needed"];
  if (/labeling/.test(n))
    return ["Fully labeled", "Partially labeled", "Unlabeled — re-label"];
  if (/refrigerant/.test(n))
    return ["No leaks seen", "Suspected leak", "Oil residue at fittings", "Service needed"];
  if (/function/.test(n))
    return ["Works properly", "Intermittent", "Not working", "Needs service"];
  if (/^condition$/.test(n))
    return ["Good for age", "Worn", "Rusty/corroded", "End of life"];
  if (/filter size/.test(n))
    return ["16x20x1", "16x25x1", "20x20x1", "20x25x1"];
  if (/supply line material|pipe material/.test(n))
    return ["Copper", "PEX", "CPVC", "Galvanized — plan replace", "Polybutylene — replace"];
  if (/corrosion/.test(n))
    return ["Minor surface rust", "Heavy corrosion", "Replace fittings"];
  if (/t&p|relief valve/.test(n))
    return ["Tested OK", "Drips/leaks", "Replace valve", "No discharge pipe"];
  if (/^(visible )?leaks?$/.test(n))
    return ["No leaks seen", "Active leak", "Signs of past leak"];
  // ── Yard / grounds tasks (Yard Cutting) — service descriptions,
  // not repair conditions. ──
  if (/^mow/.test(n))
    return ["Standard cut", "Overgrown — tall grass", "Bag clippings"];
  if (/^edge/.test(n))
    return ["Edge walks + drive", "Edges overgrown"];
  if (/trim shrubs|plant trim|^trim$/.test(n))
    return ["Light shaping", "Heavy cutback", "Remove deadwood"];
  if (/cleanup/.test(n))
    return ["Leaf cleanup", "Branch/debris pickup", "Full cleanup"];
  if (/debris haul/.test(n))
    return ["1 trailer load", "Multiple loads", "Haul to dump"];
  if (/blow off/.test(n))
    return ["Blow walks + drive", "Blow and haul debris"];
  if (/weed control|weed pull|weed\/vine/.test(n))
    return ["Spray weeds", "Hand pull beds", "Clear vines", "Pre-emergent"];
  // ── Checklist items (ROOM_PRESETS / move-in / flooring / painting). Each
  // chip is a note the crew would actually write: the defect + the fix, so
  // the AI quote and the punch list both read clearly. Above the yard +
  // generic rules on purpose: "Odor/Pests" would hit the yard /pest/ chips,
  // "Ceiling Fan" the /ceiling/ paint chips, "Range Hood" the range chips,
  // "Door/Opener" the door chips. ORDER MATTERS within this block too. ──
  if (/^overall condition$/.test(n))
    return ["Clean, good condition", "Minor wear", "Needs cleaning", "Damage — see photos"];
  if (/utilities/.test(n))
    return ["All on", "Water off", "Power off", "Gas off — can't test"];
  if (/deep clean|^cleaning$/.test(n))
    return ["Light clean", "Standard clean", "Deep clean", "Heavy — grease/trash/pet"];
  if (/trash-out|trash\/debris/.test(n))
    return ["A few bags", "Truck/trailer load", "Furniture left behind", "Haul to dump"];
  if (/odor|pests/.test(n))
    return ["No odor/pests", "Pet odor", "Smoke odor", "Roaches/mice — treat"];
  if (/paint \(overall\)/.test(n))
    return ["Touch-up only", "Full repaint", "Ceilings too", "Smoke/nicotine — prime"];
  if (/blinds \(overall\)/.test(n))
    return ["All good", "Replace damaged (count)", "Replace all"];
  if (/light bulbs/.test(n))
    return ["All working", "Replace bulbs (count)"];
  if (/door stops/.test(n))
    return ["Install missing", "Replace damaged"];
  if (/keys|remote/.test(n))
    return ["All keys present", "Missing keys", "Garage remote missing", "Mailbox key missing"];
  if (/ceiling fan/.test(n))
    return ["Works OK", "Wobbles — balance", "Missing blade/globe", "Pull chain broken", "Replace fan"];
  if (/under-sink/.test(n))
    return ["No leaks", "Active leak", "Water damage in cabinet", "Replace P-trap"];
  if (/disposal/.test(n))
    return ["Works OK", "Jammed — reset", "Leaking", "Replace unit"];
  if (/hood|microwave/.test(n))
    return ["Works OK", "Light/fan out", "Replace filter", "Needs degreasing", "Replace"];
  if (/range|oven/.test(n))
    return ["Works OK", "Burner out", "Replace drip pans", "Missing knobs", "Needs degreasing", "Replace range"];
  if (/refrigerator/.test(n))
    return ["Works OK", "Not cooling", "Ice maker out", "Missing shelf/drawer", "Needs cleaning", "Replace"];
  if (/dishwasher/.test(n))
    return ["Works OK", "Won't drain", "Leaks", "Missing rack", "Needs cleaning", "Replace"];
  if (/^appliances$/.test(n))
    return ["All work", "Needs cleaning", "Repair (which)", "Replace (which)"];
  if (/shower rod/.test(n))
    return ["Re-secure rod", "Replace rod", "Replace shower door", "Adjust door"];
  if (/^tub\/shower$/.test(n))
    return ["Re-caulk", "Slow drain — clear", "Drips — replace cartridge", "Replace shower head", "Reglaze tub", "Clean soap scum/mildew"];
  if (/^toilet$/.test(n))
    return ["Runs — flapper/fill valve", "Rocks — reset wax ring", "Clogged", "Replace seat", "Leaks at base", "Replace toilet"];
  if (/^sink\/vanity$/.test(n))
    return ["Slow drain — clear", "Drips — replace faucet", "Replace stopper", "Vanity damaged", "Replace supply lines", "Re-caulk"];
  if (/^sink\/faucet$/.test(n))
    return ["Drips — replace faucet", "Low pressure — aerator", "Slow drain — clear", "Replace sprayer", "Replace supply lines", "Re-caulk sink"];
  if (/^counters?$/.test(n))
    return ["Clean", "Re-caulk backsplash", "Burn/chip — repair", "Re-seal", "Replace - laminate", "Replace - quartz", "Replace - granite"];
  if (/cabinets/.test(n) && !/counter/.test(n))
    return ["Adjust hinges", "Replace hinge", "Drawer slide broken", "Replace pulls", "Clean inside", "Repaint"];
  if (/washer box|washer\/dryer hookups/.test(n))
    return ["Valves OK", "Leaking valve", "Replace washer box", "No dryer outlet/gas"];
  if (/sensor/.test(n))
    return ["Aligned OK", "Realign", "Replace sensors"];
  if (/opener/.test(n))
    return ["Opener not working", "Replace opener", "Broken spring", "Adjust tracks/rollers", "Missing remote"];
  if (/hose bib/.test(n))
    return ["OK", "Leaking", "Replace bib", "Missing handle"];
  if (/address|mailbox/.test(n))
    return ["Install numbers", "Replace mailbox", "Mailbox lock"];
  if (/driveway\/walks/.test(n))
    return ["Clean", "Patch cracks", "Trip hazard"];
  if (/weatherstrip/.test(n))
    return ["Replace weatherstrip", "Replace threshold", "Adjust door sweep", "Daylight under door"];
  if (/smoke detector/.test(n))
    return ["Replace battery", "Replace unit", "Missing — install", "Expired — replace"];
  if (/subfloor/.test(n))
    return ["Solid", "Soft spot — repair", "Water damage — replace section", "Level/patch"];
  if (/transition/.test(n))
    return ["Replace transition strip", "Missing threshold", "Trip hazard"];
  if (/tear-out/.test(n))
    return ["Carpet + pad", "LVP/laminate", "Tile — heavy demo", "Haul-away only"];
  if (/^floor(ing)?( \(condition\)|\/carpet)?$/.test(n))
    return ["Carpet clean", "Carpet stains", "Re-stretch carpet", "Replace with carpet", "Replace with LVP", "Repair plank", "Refinish hardwood", "Replace with tile"];
  if (/^walls?(\/ceiling)?$|firewall/.test(n))
    return ["Nail holes — patch", "Drywall repair", "Touch-up paint", "Full repaint", "Water stain — prime", "Texture match"];
  if (/^doors$/.test(n))
    return ["Doesn't latch — adjust", "Hole — replace slab", "Replace knob/lever", "Missing door stop", "Touch-up paint"];
  if (/front\/back doors|exterior door|^door\/locks?$/.test(n))
    return ["Re-key", "Replace deadbolt", "Replace knob/lever", "Weatherstrip", "Doesn't latch — adjust", "Replace door"];
  if (/locks\/re-key/.test(n))
    return ["Re-key all locks", "Replace deadbolt", "Replace knob/lever", "Key all to one"];
  if (/windows\/(blinds|screens)/.test(n))
    return ["Replace blinds", "Broken slats", "Torn screen — rescreen", "Won't lock", "Broken glass", "Re-caulk"];
  if (/outlet\/switch covers/.test(n))
    return ["Replace missing covers", "Replace cracked covers", "Painted over — replace"];
  if (/gfci/.test(n))
    return ["Tests OK", "Won't reset", "Replace GFCI", "No GFCI — install"];
  if (/^electrical(\/lights)?$|^lights(\/outlets)?$|exterior lights/.test(n))
    return ["Bulbs out", "Fixture not working", "Replace fixture", "Outlet dead", "Missing cover plates", "Replace switch"];
  if (/^caulking$/.test(n))
    return ["Re-caulk tub", "Re-caulk sink", "Re-caulk backsplash", "Remove mildew"];
  if (/closet/.test(n))
    return ["Door off track", "Replace rod", "Replace shelf", "Replace closet door", "Missing pulls"];
  if (/exhaust fan/.test(n))
    return ["Not working", "Noisy — replace", "Clean grille", "Replace cover"];
  if (/dryer vent/.test(n))
    return ["Clean lint", "Reconnect duct", "Replace foil duct", "Replace exterior flap"];
  if (/^baseboards?$/.test(n))
    return ["Re-nail", "Replace section", "Touch-up paint", "Missing quarter round"];
  if (/railings?$/.test(n))
    return ["Loose — re-secure", "Replace baluster", "Paint/stain"];
  if (/doorbell/.test(n))
    return ["Not working", "Replace button", "Replace chime"];
  if (/mirror|medicine/.test(n))
    return ["Desilvered — replace", "Re-secure", "Replace cabinet", "Missing shelf"];
  if (/towel|tp holder/.test(n))
    return ["Loose — re-secure", "Missing — install", "Replace"];
  if (/^landscaping$|^yard$/.test(n))
    return ["Mow/trim overgrowth", "Weeds in beds", "Remove dead shrubs", "Trim limbs off roof", "Haul yard debris"];
  if (/^siding/.test(n))
    return ["Loose panel — re-secure", "Cracked/hail — replace panels", "Rot — replace board", "Peeling paint", "Pressure wash"];
  if (/^gutters/.test(n))
    return ["Clean", "Loose — re-secure", "Leaking seam", "Downspout missing", "Add extension"];
  if (/porch|deck/.test(n))
    return ["Loose/rotted boards", "Loose railing", "Re-stain/seal", "Pressure wash", "Trip hazard"];
  if (/^fenc/.test(n))
    return ["Leaning — reset post", "Broken pickets", "Gate won't latch", "Replace section", "Stain/paint"];
  if (/condenser/.test(n))
    return ["Runs OK", "Not running", "Clean coils", "Bent fins", "Level the pad"];
  if (/^hvac/.test(n))
    return ["Heat + cool work", "No cooling", "No heat", "Service/tune-up", "Replace filter"];
  if (/water heater/.test(n))
    return ["Hot water OK", "No hot water", "Leaking", "Check T&P valve", "Flush tank", "Replace unit"];
  if (/air filter/.test(n))
    return ["Dirty — replace", "Missing — install", "Note size"];
  if (/thermostat/.test(n))
    return ["Works OK", "Blank — batteries", "Replace", "Check wiring"];
  if (/breaker panel/.test(n))
    return ["Label breakers", "Missing blanks", "Replace breaker", "Cover plate"];
  if (/smoke\/co/.test(n))
    return ["All tested OK", "Replace batteries", "Missing — install", "Expired — replace", "Need CO detector"];
  if (/window casings/.test(n))
    return ["Touch-up paint", "Full repaint", "Re-caulk", "Fill/sand"];
  if (/^ceiling$/.test(n))
    return ["Water stain — prime", "Repaint ceiling", "Patch/texture", "Popcorn — scrape"];
  if (/visual check/.test(n))
    return ["Looks good", "Damage found", "Repair needed"];
  if (/stain touch/.test(n))
    return ["Spot stain", "Full re-stain needed"];
  if (/mulch/.test(n))
    return ["1–2 yards mulch", "3+ yards mulch", "Re-edge beds"];
  if (/pest/.test(n))
    return ["No pests seen", "Ant mounds", "Grub damage", "Treatment needed"];
  // ── Standard repair-condition rules ──
  if (/sink|faucet|vanity|toilet|tub|shower|connect/.test(n))
    return ["Fix leak", "Replace fixture", "Unclog", "Re-caulk", "Tighten", "Replace supply line"];
  if (/wall|ceiling/.test(n))
    return ["Patch", "Touch-up paint", "Full repaint", "Drywall repair", "Texture match"];
  if (/breaker|panel/.test(n))
    return ["Label breakers", "Replace breaker", "Tighten connections", "Cover plate"];
  if (/gfci|outlet|switch/.test(n))
    return ["Replace outlet", "Replace cover plate", "Replace switch", "Tighten"];
  if (/electric|light/.test(n))
    return ["Replace bulb", "Replace cover plate", "Replace fixture", "Replace switch", "Re-secure"];
  if (/floor/.test(n))
    return ["Replace with LVP", "Replace with carpet", "Replace with tile", "Refinish hardwood", "Patch", "Repair plank"];
  if (/door|lock/.test(n) && !/window/.test(n))
    return ["Adjust", "Replace hardware", "Replace door", "Re-key", "Weatherstrip"];
  if (/window|blind/.test(n))
    return ["Replace blinds", "Re-caulk", "Replace screen", "Repair sash"];
  if (/cabinet/.test(n) && !/medicine/.test(n))
    return ["Adjust hinges", "Replace handle", "Repaint", "Replace shelf"];
  if (/exhaust|vent/.test(n))
    return ["Clean", "Replace", "Replace cover"];
  if (/appliance/.test(n))
    return ["Replace", "Repair", "Clean", "Check connections"];
  if (/caulk/.test(n))
    return ["Re-caulk", "Remove mildew"];
  if (/baseboard|trim|railing/.test(n))
    return ["Replace section", "Touch-up paint", "Re-nail", "Re-secure"];
  if (/counter/.test(n))
    return ["Replace - laminate", "Replace - butcher block", "Replace - quartz", "Replace - granite", "Re-seal", "Polish"];
  if (/mirror|medicine/.test(n))
    return ["Replace", "Re-secure", "Replace hardware"];
  if (/towel|tp|paper holder/.test(n))
    return ["Re-secure", "Replace"];
  if (/siding|stucco/.test(n))
    return ["Patch", "Repaint", "Replace section"];
  if (/gutter|downspout/.test(n))
    return ["Clean", "Re-secure", "Replace section"];
  if (/porch|deck/.test(n))
    return ["Re-seal", "Re-stain", "Replace boards"];
  if (/landscape|yard/.test(n))
    return ["Trim", "Remove debris", "Mulch"];
  if (/fenc/.test(n))
    return ["Replace section", "Repaint", "Re-secure"];
  if (/hvac|condenser|furnace/.test(n))
    return ["Service", "Replace filter", "Repair", "Clean coils"];
  if (/filter/.test(n))
    return ["Replace filter", "Clean"];
  if (/water heater|tankless/.test(n))
    return ["Flush tank", "Replace anode", "Replace unit", "Check relief valve"];
  if (/smoke|co detect|carbon/.test(n))
    return ["Replace battery", "Replace unit", "Test"];
  if (/fire ext|extinguisher/.test(n))
    return ["Inspect charge", "Replace", "Mount"];
  if (/thermostat/.test(n))
    return ["Replace", "Calibrate", "Check wiring"];
  if (/garage|opener/.test(n))
    return ["Lubricate tracks", "Replace spring", "Replace opener"];
  if (/closet/.test(n))
    return ["Adjust door", "Replace rod", "Replace shelf"];
  if (/doorbell/.test(n))
    return ["Replace", "Repair wiring"];
  return ["Replace", "Repair needed", "Missing", "Broken", "Clean"];
}

// Display order for the room selection grid
const ROOM_ORDER = [
  "Kitchen", "Living Room",
  "Dining Room", "Entry",
  "Hallway/Stairs", "Laundry Room",
  "Bedroom 1", "Bedroom 2",
  "Bedroom 3", "Bedroom 4",
  "Bathroom 1", "Bathroom 2",
  "Bathroom 3", "Garage",
  "Exterior", "Whole Unit",
  "Compliance",
];

/* ── Inspection types ───────────────────────────────────────────────
   Six entry-flow flavors. The user picks one before selecting areas;
   the choice controls which areas appear in the chip grid AND which
   item checklist each area walks through. The choice also gets
   stamped on the resulting InspectionData so the AI parser knows
   what kind of work to scope. */

export type InspectionType = "move-out" | "move-in" | "flooring" | "painting" | "yard" | "fence" | "initial";

// Fence inspection — one area per fence run (measured as LENGTH × HEIGHT,
// see the size card) plus each gate and a "Whole Fence" area for the facts
// that price the job (material, height, age, access, permits, haul-away).
// Statuses read Good / Worn / Repair / Replace (same S/F/P/D codes).
const FENCE_AREAS = ["Front Fence", "Back Fence", "Left Side Fence", "Right Side Fence", "Gate 1", "Gate 2", "Whole Fence"];
const FENCE_RUN_ITEMS = [
  "Posts", "Post Footings", "Rails/Stringers", "Pickets/Panels",
  "Fasteners/Brackets", "Bottom Rot/Ground Contact", "Stain/Paint/Sealer", "Vegetation on Fence",
];
const GATE_ITEMS = ["Gate Frame/Sag", "Hinges", "Latch/Lock", "Gate Posts", "Gate Swing/Clearance"];
const WHOLE_FENCE_ITEMS = [
  "Material & Style", "Fence Height", "Fence Age", "Property Line/Survey",
  "Utility Locate (811)", "Permit/HOA", "Equipment Access", "Old Fence Haul-away", "Pets/Pool Code",
];
const fenceItems = (room: string): string[] =>
  /whole fence/i.test(room) ? WHOLE_FENCE_ITEMS : /gate/i.test(room) ? GATE_ITEMS : FENCE_RUN_ITEMS;

const PAINTING_ITEMS = ["Walls", "Ceiling", "Trim/Baseboards", "Doors", "Window Casings"];
// Floor-only inspection items. Was a single "Flooring" line per room
// (too thin to capture demo / transition / baseboard scope); expanded
// to walk the inspector through every sqft-priced sub-task that the
// quoting AI needs separate signal for. NO "Sqft" status row — square
// footage is a MEASUREMENT, captured by the W×L inputs at the top of
// every room card (room.sqft), not a condition to rate S/F/P/D.
const FLOORING_ITEMS = [
  "Flooring (condition)",
  "Subfloor",
  "Transitions/Thresholds",
  "Baseboards",
  "Tear-out/Haul-away",
];

// Yard/landscape areas — used by the Yard Cutting type. Each area has
// its own item preset focused on recurring grounds tasks rather than
// repair conditions.
const YARD_AREAS = [
  "Front Yard", "Back Yard", "Side Yard", "Driveway",
  "Walkways", "Fence", "Landscaping Beds",
];

const YARD_PRESETS: Record<string, string[]> = {
  "Front Yard": ["Mow", "Edge", "Trim Shrubs", "Cleanup", "Debris Haul"],
  "Back Yard":  ["Mow", "Edge", "Trim Shrubs", "Cleanup", "Debris Haul"],
  "Side Yard":  ["Mow", "Edge", "Trim", "Cleanup"],
  "Driveway":   ["Blow Off Debris", "Weed Control", "Edge"],
  "Walkways":   ["Blow Off", "Edge", "Weed Control"],
  "Fence":      ["Visual Check", "Weed/Vine Clear", "Stain Touch-up"],
  "Landscaping Beds": ["Mulch Refresh", "Weed Pull", "Plant Trim", "Pest Check"],
};

// Move-in inspection — a LIGHT version of move-out that a resident can
// walk themselves. Fewer, plain-language items per room; the goal is
// documenting baseline condition at occupancy, not scoping repairs.
const MOVE_IN_BEDROOM = ["Overall Condition", "Flooring/Carpet", "Walls/Paint", "Doors/Closet", "Windows/Blinds"];
const MOVE_IN_BATH = ["Overall Condition", "Toilet", "Sink/Vanity", "Tub/Shower", "Flooring", "Walls/Paint"];
const MOVE_IN_PRESETS: Record<string, string[]> = {
  Kitchen: ["Overall Condition", "Appliances", "Sink/Faucet", "Counters/Cabinets", "Flooring", "Walls/Paint"],
  "Living Room": ["Overall Condition", "Flooring", "Walls/Paint", "Windows/Blinds", "Lights/Outlets"],
  "Dining Room": ["Overall Condition", "Flooring", "Walls/Paint", "Windows/Blinds", "Lights/Outlets"],
  Entry: ["Overall Condition", "Door/Locks", "Flooring", "Walls/Paint"],
  "Hallway/Stairs": ["Overall Condition", "Flooring", "Walls/Paint", "Lights"],
  "Laundry Room": ["Overall Condition", "Washer/Dryer Hookups", "Flooring", "Walls/Paint"],
  "Bedroom 1": MOVE_IN_BEDROOM,
  "Bedroom 2": MOVE_IN_BEDROOM,
  "Bedroom 3": MOVE_IN_BEDROOM,
  "Bedroom 4": MOVE_IN_BEDROOM,
  "Bathroom 1": MOVE_IN_BATH,
  "Bathroom 2": MOVE_IN_BATH,
  "Bathroom 3": MOVE_IN_BATH,
  Garage: ["Overall Condition", "Door/Opener", "Floor", "Walls"],
  Exterior: ["Overall Condition", "Siding/Paint", "Porch/Deck", "Yard", "Fence"],
};

const moveInItems = (room: string): string[] => {
  const exact = MOVE_IN_PRESETS[room];
  if (exact) return exact;
  const baseKey = Object.keys(MOVE_IN_PRESETS).find(
    (k) => room.startsWith(k.replace(/ \d+$/, "")),
  );
  return baseKey
    ? MOVE_IN_PRESETS[baseKey]
    : ["Overall Condition", "Flooring", "Walls/Paint", "Lights/Outlets"];
};

// Structural / MEP areas — used by the Initial Walkthrough type to
// capture a comprehensive baseline (foundation/roof/HVAC/etc.) beyond
// the standard interior rooms.
const STRUCTURAL_AREAS = [
  "Foundation", "Roof", "Drainage",
  "Electrical Panel", "HVAC System", "Plumbing", "Water Heater",
];

const STRUCTURAL_PRESETS: Record<string, string[]> = {
  "Foundation":      ["Cracks", "Settling/Movement", "Moisture/Water intrusion", "Grading/Drainage"],
  "Roof":            ["Shingles/Surface", "Flashing", "Sagging", "Gutters/Downspouts", "Age/Material"],
  "Drainage":        ["Gutter Attached", "Downspout Extension", "Grade Slope", "Pooling/Standing Water"],
  "Electrical Panel": ["Brand/Age", "Capacity (Amp)", "Double-taps", "Labeling", "GFCI/AFCI"],
  "HVAC System":     ["Age", "Condition", "Refrigerant Leaks", "Function (heat + cool)", "Filter Size"],
  "Plumbing":        ["Age", "Supply Line Material", "Visible Leaks", "Function (pressure + drain)", "Visible Corrosion"],
  "Water Heater":    ["Age", "Capacity (gal)", "Leaks", "Function", "T&P Valve"],
};

interface InspectionTypeConfig {
  id: InspectionType;
  label: string;
  /** Lucide icon name registered in src/components/Icon.tsx. */
  icon: string;
  description: string;
  /** Areas suggested in the room-selection chip grid. Switching types
   *  re-renders the grid against this list AND filters the current
   *  selection down to areas the new type recognizes (so a yard
   *  inspection never carries over "Kitchen" silently). */
  suggestedRooms: string[];
  /** Per-area item checklist override. When omitted, the type uses the
   *  standard ROOM_PRESETS lookup. Flooring/Painting Only override to
   *  a fixed item set per room. Yard uses YARD_PRESETS. Initial extends
   *  ROOM_PRESETS with STRUCTURAL_PRESETS for the structural areas. */
  itemsForRoom: (room: string) => string[];
}

const moveOutItems = (room: string): string[] => {
  const exact = ROOM_PRESETS[room];
  if (exact) return exact;
  const baseKey = Object.keys(ROOM_PRESETS).find(
    (k) => room.startsWith(k.replace(/ \d+$/, "")),
  );
  return baseKey ? ROOM_PRESETS[baseKey] : ["General"];
};

export const INSPECTION_TYPES: InspectionTypeConfig[] = [
  {
    id: "move-out",
    label: "Move Out",
    icon: "package",
    description: "Move-out / vacant turn — everything to make the unit rent-ready, item by item across every area.",
    suggestedRooms: ROOM_ORDER,
    itemsForRoom: moveOutItems,
  },
  {
    id: "move-in",
    label: "Move In",
    icon: "home",
    description: "Light move-in condition check — simple enough for a resident to walk themselves.",
    // Compliance (breaker panel / GFCI checks) is pro territory; the
    // resident-friendly walk skips it.
    suggestedRooms: ROOM_ORDER.filter((r) => r !== "Compliance" && r !== "Whole Unit"),
    itemsForRoom: moveInItems,
  },
  {
    id: "flooring",
    label: "Flooring Only",
    icon: "layers",
    description: "Floor-only inspection — sqft + condition per room.",
    // Skip non-floor areas (Compliance/Exterior have no flooring to track).
    suggestedRooms: ROOM_ORDER.filter((r) => !["Compliance", "Exterior", "Whole Unit"].includes(r)),
    itemsForRoom: () => FLOORING_ITEMS,
  },
  {
    id: "painting",
    label: "Painting Only",
    icon: "paint",
    description: "Painted-surface inspection — walls, ceilings, trim, doors.",
    suggestedRooms: ROOM_ORDER.filter((r) => !["Compliance", "Exterior", "Whole Unit"].includes(r)),
    itemsForRoom: () => PAINTING_ITEMS,
  },
  {
    id: "yard",
    label: "Yard Cutting",
    icon: "leaf",
    description: "Recurring lawn/landscape service — task checklist per area.",
    suggestedRooms: YARD_AREAS,
    itemsForRoom: (r) => YARD_PRESETS[r] || ["Mow", "Cleanup"],
  },
  {
    id: "fence",
    label: "Fence",
    icon: "fence",
    description: "Fence inspection — each run by length × height, every gate, and the facts that price the job.",
    suggestedRooms: FENCE_AREAS,
    itemsForRoom: fenceItems,
  },
  {
    id: "initial",
    label: "Initial Walkthrough",
    icon: "list",
    description: "Comprehensive first visit — interior rooms + structural/MEP baseline.",
    suggestedRooms: [...ROOM_ORDER, ...STRUCTURAL_AREAS],
    itemsForRoom: (r) => STRUCTURAL_PRESETS[r] || moveOutItems(r),
  },
];

const CONDITIONS = [
  { code: "S", label: "OK", color: "var(--color-success)", bg: "#00cc6622" },
  { code: "F", label: "Fair", color: "var(--color-highlight)", bg: "#ffcc0022" },
  { code: "P", label: "Poor", color: "var(--color-warning)", bg: "#ff880022" },
  { code: "D", label: "DMG", color: "var(--color-accent-red)", bg: "#C0000022" },
];

// Re-export shared inspection types so callers like QuoteForge/VoiceWalk
// that import from "./Inspector" keep working.
export type { InspectionItem, InspectionRoom } from "@/lib/types";
import type { InspectionItem, InspectionRoom } from "@/lib/types";

export interface InspectionData {
  rooms: InspectionRoom[];
  property: string;
  client: string;
  /** Optional FKs into the new Customer/Address entities. When set, the
   *  resulting inspection job inherits the structured link; otherwise
   *  the legacy free-text `property`/`client` strings remain the source
   *  of truth. */
  customer_id?: string;
  address_id?: string;
  /** Which inspection flavor the user picked at the start (move-out /
   *  move-in / flooring / painting / yard / initial). Stamped here so QuoteForge
   *  can pass it to the AI parser and downstream code knows whether
   *  this is a comprehensive inspection, a single-trade survey, or a
   *  recurring yard-cutting log. Optional / defaults to "move-out"
   *  for backward compatibility with saved data. */
  inspection_type?: InspectionType;
}

interface Props {
  /** `ctl.clearDraft` empties the resume slot. The caller calls it only once the
   *  inspection is safely saved, so a failed save leaves nothing lost. */
  onComplete: (data: InspectionData, ctl?: { clearDraft: () => void }) => void;
  onCancel: () => void;
  /** QuoteForge's phone-back calls this when the room list is showing — the
   *  same "leave the walkthrough" as the ← button (keeps findings for Resume). */
  exitRef?: { current: (() => void) | null };
  darkMode: boolean;
  /** When set, Inspector mounts in edit mode for a saved inspection:
   *  state is seeded from `editing.initialData` instead of localStorage,
   *  the Resume banner is suppressed, the room-selection step is skipped,
   *  the header reads "Edit Inspection", and the bottom action button
   *  reads "Save Changes" instead of "Generate Quote". The parent decides
   *  via this prop whether to db.patch the existing inspection record or
   *  go through the new-inspection flow.
   *  linkedQuoteCount > 0 → show a warning banner that edits won't auto-
   *  flow into the existing quote. */
  editing?: {
    id: string;
    initialData: InspectionData;
    linkedQuoteCount: number;
  };
}

type Step = "rooms" | "inspect" | "review";

export default function Inspector({ onComplete, onCancel, darkMode, editing, exitRef }: Props) {
  const isEditing = !!editing;
  // Load saved state from localStorage — but ONLY for fresh inspections.
  // Edit mode seeds state from editing.initialData and never touches the
  // localStorage resume slot (so an in-progress edit can't pollute a
  // future fresh inspection's resume banner).
  const loadSaved = <T,>(key: string, fallback: T): T => {
    if (isEditing) return fallback;
    try {
      const v = localStorage.getItem("c_inspect_" + key);
      return v ? JSON.parse(v) : fallback;
    } catch { return fallback; }
  };

  const initialRooms = editing?.initialData.rooms ?? [];

  // In edit mode, jump straight to the "inspect" step — rooms are already
  // chosen and pre-populated from the saved record. The user navigates
  // room-by-room exactly like a fresh inspection but with their data
  // already in place.
  const [step, setStep] = useState<Step>(() =>
    isEditing ? "inspect" : loadSaved("step", "rooms" as Step)
  );
  const [selectedRooms, setSelectedRooms] = useState<string[]>(() =>
    isEditing ? initialRooms.map((r) => r.name) : loadSaved("rooms", []),
  );
  const [customRoom, setCustomRoom] = useState("");
  const [property, setProperty] = useState(() =>
    isEditing ? editing!.initialData.property : loadSaved("property", ""),
  );
  const [client, setClient] = useState(() =>
    isEditing ? editing!.initialData.client : loadSaved("client", ""),
  );
  const [customerId, setCustomerId] = useState<string | undefined>(
    () => isEditing ? editing!.initialData.customer_id : loadSaved<string | undefined>("customerId", undefined),
  );
  const [addressId, setAddressId] = useState<string | undefined>(
    () => isEditing ? editing!.initialData.address_id : loadSaved<string | undefined>("addressId", undefined),
  );
  // The active inspection type drives which areas + items per area get
  // suggested. Default to "move-out" so existing saved inspections that
  // don't have a type field land on the right preset.
  const [inspectionType, setInspectionType] = useState<InspectionType>(() =>
    isEditing
      ? (editing!.initialData.inspection_type || "move-out")
      : loadSaved("inspectionType", "move-out" as InspectionType),
  );
  const activeTypeConfig =
    INSPECTION_TYPES.find((t) => t.id === inspectionType) || INSPECTION_TYPES[0];
  const [currentRoomIdx, setCurrentRoomIdx] = useState(() =>
    isEditing ? 0 : loadSaved("roomIdx", 0),
  );
  const [roomData, setRoomData] = useState<InspectionRoom[]>(() =>
    isEditing ? initialRooms : loadSaved("roomData", []),
  );
  // uploading state replaced by uploadCount for non-blocking batch uploads
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Photo target uses a REF, not state, so its value is captured
  // synchronously at the moment the camera/gallery button is tapped
  // and read back when the file input's onChange fires. With useState
  // the update is async; a second tap on a different item's camera
  // button before the first React re-render could swap the target out
  // from under the in-flight file picker, attaching the photo to the
  // wrong item. Refs update synchronously so the race is gone, and we
  // don't need to re-render anything when the target changes.
  const photoTargetRef = useRef<{ room: number; item: number } | null>(null);
  const [inspCam, setInspCam] = useState(false);
  const [showResume, setShowResume] = useState(() =>
    isEditing ? false : !!localStorage.getItem("c_inspect_roomData"),
  );
  // Per-room voice-walk overlay. When non-null, render the VoiceWalk
  // component in single-room mode for the room at this index. On Done,
  // its raw recording is processed asynchronously by processRoomVoice
  // (Whisper + AI) — the user is auto-advanced to the next room while
  // the previous one transcribes/categorizes in the background.
  const [voiceRoomIdx, setVoiceRoomIdx] = useState<number | null>(null);
  // Phone back walks the walkthrough's own levels (review → room → room list)
  // before QuoteForge's layer leaves the inspection. During a Voice Walk it's
  // ignored (re-armed) — its Cancel throws away the recording in progress.
  const [voiceBackRearm, setVoiceBackRearm] = useState(false);
  useEffect(() => { if (voiceBackRearm) setVoiceBackRearm(false); }, [voiceBackRearm]);
  useBackLayer(voiceRoomIdx !== null && !voiceBackRearm, () => {
    useStore.getState().showToast(tr("insp.backInVoiceWalk"), "info");
    setVoiceBackRearm(true);
  }, { hold: true });
  // Per-room background processing status, keyed by room NAME (since
  // VoiceWalk's strip is keyed that way). Drives the ⏳/✓ chip badges.
  const [voiceProcessingStatus, setVoiceProcessingStatus] =
    useState<Record<string, VoiceWalkRoomStatus>>({});
  // Items whose notes field was manually opened while in good (S)
  // condition, keyed "roomIdx:itemIdx". Notes historically only rendered
  // for Fair/Poor/DMG items — but inspectors need to jot details on OK
  // items too (brand, age, "cleaned during visit"). Session-only UI
  // state; the notes themselves persist on the item.
  const [openNotes, setOpenNotes] = useState<Record<string, boolean>>({});
  // Voice-walk room picker — shown after each completed voice walk so the
  // user chooses which area to record next (any order, statuses visible).
  const [showVoicePicker, setShowVoicePicker] = useState(false);
  // Room row currently in rename mode inside the picker (index), or null.
  const [editingRoomIdx, setEditingRoomIdx] = useState<number | null>(null);
  // Mid-inspection "+ Area" input (add a room without leaving the walk).
  const [addingArea, setAddingArea] = useState(false);
  const [newAreaName, setNewAreaName] = useState("");

  // Auto-save to localStorage on every change. Suppressed in edit mode so
  // an in-progress edit can't overwrite the resume slot a fresh inspection
  // is supposed to own.
  const save = useCallback((key: string, value: unknown) => {
    if (isEditing) return;
    try {
      localStorage.setItem("c_inspect_" + key, JSON.stringify(value));
    } catch (e) {
      // localStorage full — clear old data and try again
      console.warn("localStorage save failed, clearing old inspection data:", e);
      try {
        localStorage.removeItem("c_inspect_roomData");
        if (key !== "roomData") localStorage.setItem("c_inspect_" + key, JSON.stringify(value));
      } catch { /* give up */ }
    }
  }, [isEditing]);

  useEffect(() => save("step", step), [step, save]);
  useEffect(() => save("rooms", selectedRooms), [selectedRooms, save]);
  useEffect(() => save("property", property), [property, save]);
  useEffect(() => save("client", client), [client, save]);
  useEffect(() => save("customerId", customerId), [customerId, save]);
  useEffect(() => save("addressId", addressId), [addressId, save]);
  useEffect(() => save("roomIdx", currentRoomIdx), [currentRoomIdx, save]);
  useEffect(() => save("inspectionType", inspectionType), [inspectionType, save]);
  // Save roomData but limit photo URLs to prevent localStorage overflow.
  // DEBOUNCED: serializing the WHOLE inspection (every room × item × notes
  // × photo URLs) to localStorage on every condition-chip tap and every
  // notes keystroke made taps visibly lag on phones. Trailing 600ms write
  // after the last change, plus a flush on unmount so backing out right
  // after a tap still keeps the draft current.
  const roomDataRef = useRef(roomData);
  roomDataRef.current = roomData;
  // Set once the draft is deliberately cleared (inspection submitted) so
  // the unmount flush can't resurrect the resume slot afterwards.
  const draftDead = useRef(false);
  const writeRoomDraft = useCallback(() => {
    if (draftDead.current) return;
    try {
      const compact = roomDataRef.current.map((r) => ({
        ...r,
        items: r.items.map((it) => ({
          ...it,
          photos: it.photos.slice(0, 20), // Cap at 20 photos per item for storage
        })),
      }));
      save("roomData", compact);
    } catch { /* */ }
  }, [save]);
  useEffect(() => {
    const timer = setTimeout(writeRoomDraft, 600);
    return () => clearTimeout(timer);
  }, [roomData, writeRoomDraft]);
  useEffect(() => () => writeRoomDraft(), [writeRoomDraft]);

  const clearSaved = () => {
    draftDead.current = true;
    ["step", "rooms", "property", "client", "customerId", "addressId", "roomIdx", "roomData"].forEach(
      (k) => localStorage.removeItem("c_inspect_" + k)
    );
  };

  // Leaving the walkthrough from the room list (the ← button, or phone back
  // via QuoteForge). Findings already entered stay in the resume slot
  // (QuoteForge offers "Resume") — two taps on ← used to throw it all away.
  const leaveWalkthrough = () => {
    const hasFindings = roomData.some((r) => r.items.some((it) => (it.notes || "").trim() || it.photos.length));
    if (!isEditing && !hasFindings) clearSaved();
    else if (!isEditing) useStore.getState().showToast("Inspection saved — open Full Inspection and tap Resume to keep going.", "info");
    onCancel();
  };
  if (exitRef) exitRef.current = leaveWalkthrough;
  useEffect(() => () => { if (exitRef) exitRef.current = null; }, [exitRef]);
  // review → room, room → room list; the area picker closes first.
  // Armed a tick after mount: QuoteForge pushes its own entry in the same
  // commit (parent effects run after child effects), and a resumed
  // walkthrough that opens straight on a room must sit ABOVE it.
  const [stepLayersArmed, setStepLayersArmed] = useState(false);
  useEffect(() => { const id = setTimeout(() => setStepLayersArmed(true), 0); return () => clearTimeout(id); }, []);
  useBackLayer(stepLayersArmed && step !== "rooms", () => setStep("rooms"));
  useBackLayer(stepLayersArmed && step === "review", () => setStep("inspect"));
  useBackLayer(showVoicePicker, () => setShowVoicePicker(false));

  const border = darkMode ? "#1e1e2e" : "#eee";

  /* ── Room selection helpers ── */
  const toggleRoom = (room: string) => {
    setSelectedRooms((prev) =>
      prev.includes(room) ? prev.filter((r) => r !== room) : [...prev, room]
    );
  };

  const addCustomRoom = () => {
    if (!customRoom.trim() || selectedRooms.includes(customRoom.trim())) return;
    setSelectedRooms((prev) => [...prev, customRoom.trim()]);
    setCustomRoom("");
  };

  /** Rename a room mid-inspection (custom descriptions like "Bedroom 1 —
   *  Master, upstairs"). The name is the room's identity everywhere:
   *  selection list, voice-status badges (keyed by name), and the AI gets
   *  it as context — so a descriptive rename also improves categorization. */
  const renameRoom = (idx: number, newName: string) => {
    const oldName = roomData[idx]?.name;
    const nn = newName.trim();
    if (!nn || !oldName || nn === oldName) return;
    setRoomData((prev) => prev.map((r, i) => (i === idx ? { ...r, name: nn } : r)));
    setSelectedRooms((prev) => prev.map((r) => (r === oldName ? nn : r)));
    setVoiceProcessingStatus((prev) => {
      if (!(oldName in prev)) return prev;
      const { [oldName]: status, ...rest } = prev;
      return { ...rest, [nn]: status };
    });
  };

  /** Background processing for a finished VoiceWalk recording. The user
   *  has already advanced to the next room — this runs Whisper +
   *  aiParseVoiceWalkRoom on the prior room's audio/photos and merges
   *  the resulting items into roomData. The ⏳ / ✓ status drives the
   *  strip chips so the user can see progress without blocking.
   *
   *  roomName is passed by the caller (which has the fresh roomData in
   *  scope) instead of being looked up here, so we don't need a stale
   *  closure or a side-effecting setState read. */
  // Voice-walk rooms still being analyzed in the background (Whisper + AI).
  // Generate waits for them: a room recorded moments before tapping Generate
  // used to be quoted without its findings — the late result landed after the
  // Inspector unmounted. Tracked by promise, not room name, so renaming a
  // room mid-analysis can't leave the button stuck.
  const pendingVoice = useRef(new Set<Promise<void>>());
  const [pendingVoiceCount, setPendingVoiceCount] = useState(0);

  const processRoomVoice = useCallback(async (roomIdx: number, roomName: string, result: VoiceWalkResult) => {
    if (!roomName) return;

    setVoiceProcessingStatus((prev) => ({ ...prev, [roomName]: "analyzing" }));

    try {
      // Whisper transcribe the audio. Fall back to whatever Web Speech
      // captured (`partialTranscript`) if Whisper is unavailable.
      let transcript = result.partialTranscript;
      if (result.audioBlob && result.audioBlob.size > 1024) {
        try {
          const fd = new FormData();
          fd.append("audio", result.audioBlob, `voicewalk-${roomName.replace(/\W+/g, "-")}.webm`);
          const res = await apiFetch("/api/transcribe", { method: "POST", body: fd });
          if (res.ok) {
            const data = await res.json();
            const text = (data.text as string) || "";
            console.log(`[Inspector] Whisper for "${roomName}": ${result.audioBlob.size}B → ${text.length} chars`);
            if (text.trim()) transcript = text.trim();
          } else {
            // Toasts stay user-friendly; technical detail goes to console.
            // We always have partialTranscript as a fallback, so transcription
            // failure isn't a hard error — downgrade to warning severity.
            const errBody = await res.json().catch(() => ({}));
            const fellBackMsg = result.partialTranscript
              ? "using live preview text"
              : "no narration captured";
            if (res.status === 503) {
              useStore.getState().showToast(
                `Voice transcription unavailable — ${fellBackMsg}.`,
                "warning"
              );
            } else {
              useStore.getState().showToast(
                `Voice transcription failed — ${fellBackMsg}.`,
                "warning"
              );
            }
            console.warn("[Inspector] Whisper failed:", res.status, errBody);
          }
        } catch (e) {
          console.warn("[Inspector] Whisper network error:", e);
        }
      } else {
        console.warn(`[Inspector] No audio blob for "${roomName}" (size ${result.audioBlob?.size || 0}B); using partial transcript only`);
      }

      // A size said out loud ("12 by 14", "6 foot fence, 120 feet long")
      // fills the size boxes — only the ones still empty, so typed wins.
      const dims = spokenDims(transcript, inspectionType === "fence" ? "fence" : "room");
      if (dims) {
        setRoomData((prev) => prev.map((r, ri) => {
          if (ri !== roomIdx) return r;
          const width = r.width || dims.width || 0;
          const length = r.length || dims.length || 0;
          if (width === (r.width || 0) && length === (r.length || 0) && !(dims.sqft && !r.sqft)) return r;
          const sqft = width && length ? +(width * length).toFixed(1) : (r.sqft || dims.sqft || 0);
          return { ...r, width: width || undefined, length: length || undefined, sqft };
        }));
      }

      if (!transcript && result.photos.length === 0) {
        // Nothing to feed AI. Mark as failed so the chip shows ✕.
        setVoiceProcessingStatus((prev) => ({ ...prev, [roomName]: "failed" }));
        return;
      }

      // AI categorization. Use the ACTIVE inspection type's checklist for
      // this room — the same `type × area` source the form scaffold and
      // VoiceWalk use — NOT the legacy move-out ROOM_PRESETS map. With the
      // legacy lookup, a Painting/Yard/Initial/Move-In walk got move-out
      // item names, so the AI's findings didn't name-match the scaffold and
      // were appended as near-duplicates instead of filling it (and the
      // re-record merge, also name-keyed, never engaged). Trade gap-fill
      // keeps generic areas relevant for specialized orgs.
      const typeCfg = INSPECTION_TYPES.find((t) => t.id === inspectionType) || INSPECTION_TYPES[0];
      const checklist = applyTradeChecklist(typeCfg.itemsForRoom(roomName), useStore.getState().org?.primary_trade);
      console.log(`[Inspector] AI for "${roomName}": ${transcript.length} chars, ${result.photos.length} photos, ${checklist.length} checklist items`);
      const items = await aiParseVoiceWalkRoom(
        roomName,
        transcript,
        result.photos,
        checklist,
        property,
        client,
        inspectionType,
      );
      console.log(`[Inspector] AI returned ${items.length} items for "${roomName}":`, items.map((it) => `${it.name}[${it.condition}]`).join(", "));

      // Merge into roomData. Policy:
      //  1. Drop scaffold-S items the user never touched (they're the
      //     default placeholders and would clutter the result).
      //  2. Keep user-edited items (non-S, OR has notes, OR has photos).
      //  3. For each AI item, drop it if a user-edited item with the
      //     same name already exists — user edits win over AI for the
      //     same component. Otherwise append.
      //  4. AI items with a name matching a dropped scaffold replace it.
      // This prevents the previous duplicate-Flooring problem where AI
      // and scaffold both produced an entry under the same name.
      if (items.length > 0) {
        // Severity order for condition merging — a re-recorded room can
        // UPGRADE an item's condition (S→F→P→D) but never downgrade it
        // (the second pass not mentioning damage doesn't undo it).
        const SEV: Record<string, number> = { S: 0, F: 1, P: 2, D: 3 };
        const worse = (a: string, b: string) => ((SEV[b] ?? 0) > (SEV[a] ?? 0) ? b : a);
        // Append new narration to existing notes unless one already
        // contains the other (re-recordings often restate the finding).
        const mergeNotes = (oldN: string, newN: string): string => {
          const o = (oldN || "").trim();
          const n = (newN || "").trim();
          if (!n) return o;
          if (!o) return n;
          if (o.toLowerCase().includes(n.toLowerCase())) return o;
          if (n.toLowerCase().includes(o.toLowerCase())) return n;
          return `${o}. ${n}`;
        };
        setRoomData((prev) => prev.map((r, ri) => {
          if (ri !== roomIdx) return r;
          const isUserEdited = (it: InspectionItem) =>
            it.condition !== "S" || !!(it.notes && it.notes.trim()) || (it.photos && it.photos.length > 0);
          // Keep EVERY existing checklist item. Items the inspector didn't
          // talk about must persist (blank, condition "S") so they can still
          // be filled in by hand — they used to get dropped, which deleted
          // the whole checklist except the few things mentioned. Per item:
          // user edits always win; otherwise the AI's assessment replaces the
          // untouched scaffold for that component; otherwise keep the scaffold
          // as-is. Then append any AI findings that aren't on the checklist.
          const aiByName = new Map(items.map((it) => [it.name.toLowerCase(), it]));
          const existingNames = new Set(r.items.map((it) => it.name.toLowerCase()));
          const merged = r.items.map((it) => {
            const ai = aiByName.get(it.name.toLowerCase());
            if (!ai) return it;
            // Untouched scaffold → the AI's assessment replaces it (first
            // recording of the room, unchanged behavior).
            if (!isUserEdited(it)) return ai;
            // Item already carries findings (a prior recording or hand
            // entry): a re-record ADDS ON instead of being dropped —
            // worse condition wins, notes append (deduped), photos union.
            // A second-pass "S with nothing new" (no photos) is skipped
            // entirely so filler like "no issues" can't pollute real notes.
            if ((SEV[ai.condition] ?? 0) === 0 && !(ai.photos && ai.photos.length)) return it;
            const photos = [...(it.photos || [])];
            for (const p of ai.photos || []) if (!photos.includes(p)) photos.push(p);
            return {
              ...it,
              condition: worse(it.condition, ai.condition),
              notes: mergeNotes(it.notes, ai.notes),
              photos,
            };
          });
          const extra = items.filter((it) => !existingNames.has(it.name.toLowerCase()));
          // A second take of the room must not bring repeats back: one home
          // per photo across the whole room (lib/voicewalk-photos.ts).
          return { ...r, items: assignPhotosOnce([...merged, ...extra]) };
        }));
      } else {
        useStore.getState().showToast(`AI couldn't categorize "${roomName}" — checklist scaffold kept.`, "warning");
      }
      setVoiceProcessingStatus((prev) => ({ ...prev, [roomName]: "done" }));
    } catch (err) {
      console.error(`[Inspector] processRoomVoice failed for "${roomName}":`, err);
      setVoiceProcessingStatus((prev) => ({ ...prev, [roomName]: "failed" }));
      useStore.getState().showToast(`Processing failed for ${roomName}`, "error");
    }
  }, [property, client, inspectionType]);

  // Type-aware item picker. Falls back to the standard ROOM_PRESETS
  // for any area the active type doesn't have an override for. Used by
  // startInspection AND the mid-inspection "+ Area" flow.
  const itemsFor = (room: string): string[] => {
    const fromType = applyTradeChecklist(
      activeTypeConfig.itemsForRoom(room),
      useStore.getState().org?.primary_trade,
    );
    return fromType.length > 0 ? fromType : ["General"];
  };

  const startInspection = () => {
    // ALWAYS a delta. Preserve every existing room's items / photos /
    // sqft / dimensions; initialize new rooms (added via the selection
    // screen) with a fresh checklist; drop rooms the user un-selected.
    // This used to be edit-mode only — a FRESH inspection that went Back
    // to add an area and tapped Start again rebuilt everything from
    // scratch and wiped every finding. The Resume banner's Discard is
    // the intentional way to reset.
    const existing = new Map(roomData.map((r) => [r.name, r]));
    const data = selectedRooms.map((room) => {
      const prior = existing.get(room);
      if (prior) return prior;
      const items = itemsFor(room).map(
        (name) => ({ name, condition: "S", notes: "", photos: [] }),
      );
      return { name: room, sqft: 0, items };
    });
    setRoomData(data);
    setCurrentRoomIdx(0);
    setStep("inspect");
  };

  /** Mid-inspection area add — appends a room with its type-appropriate
   *  checklist and jumps to it, no trip back through the setup screen. */
  const addAreaMidInspection = (name: string) => {
    const nn = name.trim();
    if (!nn) return;
    if (roomData.some((r) => r.name.toLowerCase() === nn.toLowerCase())) {
      useStore.getState().showToast(tr("insp.areaExists"), "warning");
      return;
    }
    const items = itemsFor(nn).map(
      (n) => ({ name: n, condition: "S", notes: "", photos: [] }),
    );
    setRoomData((prev) => [...prev, { name: nn, sqft: 0, items }]);
    setSelectedRooms((prev) => (prev.includes(nn) ? prev : [...prev, nn]));
    setCurrentRoomIdx(roomData.length); // index of the appended room
    setNewAreaName("");
    setAddingArea(false);
  };

  /* ── Inspection helpers ── */
  const updateItem = (roomIdx: number, itemIdx: number, field: keyof InspectionItem, value: string | string[]) => {
    setRoomData((prev) =>
      prev.map((r, ri) =>
        ri === roomIdx
          ? {
              ...r,
              items: r.items.map((it, ii) =>
                ii === itemIdx ? { ...it, [field]: value } : it
              ),
            }
          : r
      )
    );
  };

  // Compress image before upload
  // Inspection photos are evidence the customer opens full size on the report
  // link, so keep them sharp: 2560px / 0.88 (about 1 MB), not 1200px / 0.7.
  const compressFile = async (file: File, maxSize = 2560): Promise<Blob> => {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        let w = img.width, h = img.height;
        if (w > maxSize || h > maxSize) {
          if (w > h) { h = Math.round(h * maxSize / w); w = maxSize; }
          else { w = Math.round(w * maxSize / h); h = maxSize; }
        }
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d")!.drawImage(img, 0, 0, w, h);
        canvas.toBlob((blob) => resolve(blob || file), "image/jpeg", 0.88);
      };
      img.onerror = () => resolve(file);
      img.src = URL.createObjectURL(file);
    });
  };

  const [uploadCount, setUploadCount] = useState(0);

  const uploadPhoto = async (file: File, roomIdx: number, itemIdx: number) => {
    setUploadCount((c) => c + 1);
    try {
      const compressed = await compressFile(file);
      const path = `inspections/${Date.now()}_${Math.random().toString(36).slice(2, 6)}.jpg`;
      const { error } = await supabase.storage.from("receipts").upload(path, compressed);
      if (error) throw error;
      const { data } = supabase.storage.from("receipts").getPublicUrl(path);
      const url = data.publicUrl;
      setRoomData((prev) =>
        prev.map((r, ri) =>
          ri === roomIdx
            ? { ...r, items: r.items.map((it, ii) => ii === itemIdx ? { ...it, photos: [...it.photos, url] } : it) }
            : r
        )
      );
    } catch (err) {
      console.error("Photo upload failed:", err);
      useStore.getState().showToast("Photo upload failed", "error");
    }
    setUploadCount((c) => c - 1);
  };

  // Batch upload — multiple files at once, non-blocking
  const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    // Read the target the user intended at click-time (set on the ref
    // immediately before `.click()`). Reading the ref instead of state
    // guarantees we get the value the user actually targeted, not a
    // stale value from a previous tap or an interleaved re-render.
    const target = photoTargetRef.current;
    if (!files?.length || !target) return;
    // Upload all files concurrently
    Array.from(files).forEach((file) => {
      uploadPhoto(file, target.room, target.item);
    });
    if (cameraRef.current) cameraRef.current.value = "";
    if (fileRef.current) fileRef.current.value = "";
  };

  // Same as handlePhotoSelect but for the in-app CameraModal, which hands
  // back File[] directly instead of via an <input> change event.
  const handleCapturedFiles = (files: File[]) => {
    const target = photoTargetRef.current;
    if (!files.length || !target) return;
    files.forEach((file) => uploadPhoto(file, target.room, target.item));
  };

  const addItemToRoom = (roomIdx: number) => {
    setRoomData((prev) =>
      prev.map((r, ri) =>
        ri === roomIdx
          ? { ...r, items: [...r.items, { name: "Custom Item", condition: "S", notes: "", photos: [] }] }
          : r
      )
    );
  };

  /* ── Review helpers ── */
  const findingsCount = roomData.reduce(
    (s, r) => s + r.items.filter((it) => it.condition !== "S").length,
    0
  );
  // A clean walk (nothing Fair / Poor / Damaged) is a real result for ANY
  // inspection type: it can be finished and saved, then opened and sent. The
  // rating defaults to OK, so "nothing marked" could also mean "never looked":
  // finishing with zero findings needs the owner to say everything passed.
  const needsAllClear = !isEditing && findingsCount === 0;
  const photosCount = roomData.reduce(
    (s, r) => s + r.items.reduce((ss, it) => ss + it.photos.length, 0),
    0
  );

  const [allClear, setAllClear] = useState(false);
  const finishBlocked = pendingVoiceCount > 0 || (needsAllClear && !allClear);

  const handleGenerate = () => {
    // The resume slot is NOT cleared here any more: the caller clears it via
    // ctl.clearDraft once the inspection has saved (a failed save used to lose
    // the draft). Edit mode has no slot to clear (we never wrote there), so
    // editing a saved inspection can't nuke a fresh inspection's resume slot.
    onComplete({
      rooms: roomData,
      property,
      client,
      customer_id: customerId,
      address_id: addressId,
      inspection_type: inspectionType,
    }, { clearDraft: () => { if (!isEditing) clearSaved(); } });
  };

  /* ═══════════════════════════════════
     ROOM SELECTION
     ═══════════════════════════════════ */
  if (step === "rooms") {
    return (
      <div className="fi">
        <TopBar title={isEditing ? tr("insp.editInspection") : tr("insp.newInspection")} icon="search" color="#3ee08f" onBack={leaveWalkthrough} />

        {/* Linked-quote warning — surfaces in edit mode when one or more
            quotes were previously generated from this inspection. The
            edit doesn't auto-update those quotes, so the user knows to
            regenerate if they want the changes flowed through. */}
        {isEditing && (editing?.linkedQuoteCount ?? 0) > 0 && (
          <div
            className="cd mb statusstrip"
            style={{
              ["--c" as any]: "var(--color-accent-red)",
              padding: 10,
            }}
          >
            <b style={{ fontSize: 15 }}>⚠ This inspection has {editing!.linkedQuoteCount} linked quote{editing!.linkedQuoteCount === 1 ? "" : "s"}</b>
            <div className="dim" style={{ fontSize: 13, marginTop: 2 }}>
              Edits will not auto-update the existing quote{editing!.linkedQuoteCount === 1 ? "" : "s"} — regenerate from this inspection to flow the changes through.
            </div>
          </div>
        )}

        {/* Resume banner */}
        {showResume && roomData.length > 0 && (
          <div
            className="cd mb statusstrip"
            style={{
              ["--c" as any]: "var(--color-warning)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <div>
              <b style={{ fontSize: 15 }}>Resume inspection?</b>
              <div className="dim" style={{ fontSize: 13 }}>
                {property || "Untitled"} · {roomData.length} areas
              </div>
            </div>
            <div className="row">
              <button
                className="bb"
                onClick={() => { setStep(roomData.length ? "inspect" : "rooms"); setShowResume(false); }}
                style={{ fontSize: 14, padding: "5px 12px" }}
              >
                Resume
              </button>
              <button
                className="bo"
                onClick={() => {
                  clearSaved();
                  setRoomData([]);
                  setSelectedRooms([]);
                  setProperty("");
                  setClient("");
                  setCustomerId(undefined);
                  setAddressId(undefined);
                  setCurrentRoomIdx(0);
                  setShowResume(false);
                }}
                style={{ fontSize: 14, padding: "5px 10px", color: "var(--color-accent-red)" }}
              >
                Discard
              </button>
            </div>
          </div>
        )}

        {/* Property + Client */}
        <div className="cd mb">
          <CustomerPicker
            prop={property}
            setProp={setProperty}
            client={client}
            setClient={setClient}
            customerId={customerId}
            setCustomerId={setCustomerId}
            addressId={addressId}
            setAddressId={setAddressId}
          />
        </div>

        {/* Inspection-type chip strip. Five flavors; the active one
            drives both the suggested-rooms grid below AND the per-area
            item checklist each room walks through. Switching types
            filters the current selection to areas the new type
            recognizes (never auto-discards picks the new type still
            supports — Move-Out → Flooring keeps Kitchen/Living Room
            etc.; Move-Out → Yard drops them because Yard has its own
            area set). */}
        <div className="cd mb" style={{ padding: 10 }}>
          <h4 style={{ fontSize: 15, marginBottom: 6 }}>{tr("insp.inspectionType")}</h4>
          <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 4 }}>
            {INSPECTION_TYPES.map((t) => {
              const active = t.id === inspectionType;
              return (
                <button
                  key={t.id}
                  onClick={() => {
                    if (t.id === inspectionType) return;
                    const prevType = activeTypeConfig;
                    setInspectionType(t.id);
                    // Filter the current selection down to areas the
                    // new type knows about. Move-Out → Flooring keeps
                    // shared rooms; Move-Out → Yard drops everything.
                    // User-typed CUSTOM areas (not a preset of the type
                    // they were added under) survive the switch.
                    setSelectedRooms((prev) =>
                      prev.filter(
                        (r) =>
                          t.suggestedRooms.includes(r) ||
                          !prevType.suggestedRooms.includes(r),
                      ),
                    );
                  }}
                  title={tr(`insp.typeDesc.${t.id}`)}
                  style={{
                    flexShrink: 0,
                    padding: "6px 12px",
                    borderRadius: 16,
                    fontSize: 14,
                    fontFamily: "Oswald",
                    letterSpacing: ".04em",
                    background: active ? "var(--color-primary)" : "transparent",
                    color: active ? "#fff" : "var(--color-primary)",
                    border: `1px solid var(--color-primary)`,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <Icon
                    name={t.icon}
                    size={14}
                    color={active ? "#fff" : "var(--color-primary)"}
                    strokeWidth={2}
                  />
                  {tr(`insp.type.${t.id}`)}
                </button>
              );
            })}
          </div>
          <p className="dim" style={{ fontSize: 13, margin: "6px 0 0" }}>
            {tr(`insp.typeDesc.${activeTypeConfig.id}`)}
          </p>
        </div>

        {/* Room checklist */}
        <div className="cd mb">
          <h4 style={{ fontSize: 15, marginBottom: 8 }}>{tr("insp.selectAreas")}</h4>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
            {activeTypeConfig.suggestedRooms.map((room) => {
              const checked = selectedRooms.includes(room);
              return (
                <label
                  key={room}
                  onClick={() => toggleRoom(room)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "6px 8px",
                    borderRadius: 6,
                    cursor: "pointer",
                    fontSize: 14,
                    background: checked ? "var(--color-primary)" + "22" : "transparent",
                    border: `1px solid ${checked ? "var(--color-primary)" : border}`,
                  }}
                >
                  <span style={{ color: checked ? "var(--color-primary)" : "#888", fontSize: 16 }}>
                    {checked ? "☑" : "☐"}
                  </span>
                  {room}
                </label>
              );
            })}
          </div>

          {/* Custom room */}
          <div className="row" style={{ marginTop: 8 }}>
            <input
              value={customRoom}
              onChange={(e) => setCustomRoom(e.target.value)}
              placeholder={tr("insp.addCustomArea")}
              style={{ flex: 1, fontSize: 14 }}
              onKeyDown={(e) => e.key === "Enter" && addCustomRoom()}
            />
            <button className="bo" onClick={addCustomRoom} style={{ fontSize: 14, padding: "5px 10px" }}>
              + Add
            </button>
          </div>

          {/* Custom rooms added — only TRUE custom areas (typed in above)
              belong here. Filter against the active type's suggested
              rooms, not ROOM_PRESETS: the structural/yard preset areas
              (Foundation, Front Yard, …) aren't ROOM_PRESETS keys, so
              they used to fall down here as removable "custom" chips
              while the classic rooms didn't. Preset areas toggle off in
              the grid; this list is for one-off additions only. */}
          {selectedRooms
            .filter((r) => !activeTypeConfig.suggestedRooms.includes(r))
            .map((r) => (
              <div
                key={r}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "3px 8px",
                  borderRadius: 12,
                  fontSize: 15,
                  background: "var(--color-primary)" + "22",
                  color: "var(--color-primary)",
                  margin: "4px 4px 0 0",
                }}
              >
                {r}
                <span
                  onClick={() => setSelectedRooms((prev) => prev.filter((x) => x !== r))}
                  style={{ cursor: "pointer", color: "var(--color-accent-red)" }}
                >
                  ✕
                </span>
              </div>
            ))}
        </div>

        {/* Start button */}
        <button
          className="bb"
          onClick={startInspection}
          disabled={!selectedRooms.length || !property}
          style={{
            width: "100%",
            padding: 12,
            fontSize: 17,
            opacity: !selectedRooms.length || !property ? 0.5 : 1,
          }}
        >
          {isEditing ? tr("insp.continueEditing") : tr("insp.startInspection")} ({selectedRooms.length} {tr("insp.areas")}) →
        </button>
        <p className="dim" style={{ fontSize: 13, textAlign: "center", marginTop: 6 }}>
          Each room has a Voice mic — tap it inside the inspection to record continuously and let AI fill the checklist.
        </p>
      </div>
    );
  }

  /* ═══════════════════════════════════
     ROOM INSPECTION
     ═══════════════════════════════════ */
  if (step === "inspect") {
    const room = roomData[currentRoomIdx];
    if (!room) return null;

    // When the user taps the per-room mic, render VoiceWalk in
    // single-room mode for that room. On Done, merge findings into
    // the room's items (replacing scaffold S items so the AI's
    // conditioned items don't duplicate them).
    if (voiceRoomIdx !== null) {
      const voiceRoom = roomData[voiceRoomIdx];
      if (!voiceRoom) {
        setVoiceRoomIdx(null);
      } else {
        return (
          <>
            <VoiceWalkTip show={true} />
            <VoiceWalk
            // Remount on auto-advance so VoiceWalk's internal state
            // (currentIdx, recordings, mentioned, audio chunks) starts
            // fresh for the new room instead of carrying state from
            // the previous one.
            key={voiceRoomIdx}
            property={property}
            client={client}
            // Pass ONLY the active room. VoiceWalk's currentIdx defaults
            // to 0 so it naturally shows rooms[0] = the active room.
            // The strip is hidden in singleRoom mode anyway, so passing
            // the full list bought nothing and caused the title /
            // checklist / audio-bucket to all key off the wrong room.
            rooms={[voiceRoom.name]}
            singleRoom
            // Single source of truth — the same `type × area` checklist
            // the Inspector form uses. Without this, VoiceWalk falls
            // back to the legacy move-out ROOM_PRESETS map and shows
            // Kitchen voice prompts even on a Painting/Yard/Initial
            // inspection. Threading the active type's items function
            // here keeps the voice "things to mention" list in lockstep
            // with what the user sees on the inspection form.
            itemsForRoom={itemsFor}
            roomStatuses={voiceProcessingStatus}
            onComplete={(result) => {
              // Capture the index AND name BEFORE we mutate state —
              // processRoomVoice runs in the background and needs both.
              const idx = voiceRoomIdx;
              const name = idx !== null ? roomData[idx]?.name : undefined;
              if (idx !== null && name) {
                // Fire and forget. The user advances immediately; the
                // chip in the strip flips ⏳ → ✓ when this finishes.
                const job: Promise<void> = processRoomVoice(idx, name, result)
                  .catch(() => { /* logged inside processRoomVoice */ })
                  .finally(() => {
                    pendingVoice.current.delete(job);
                    setPendingVoiceCount(pendingVoice.current.size);
                  });
                pendingVoice.current.add(job);
                setPendingVoiceCount(pendingVoice.current.size);
              }
              // Show the all-rooms picker so the user CHOOSES the next
              // area (used to force sequential auto-advance — inspectors
              // don't walk houses in list order). Processing continues in
              // the background either way.
              setVoiceRoomIdx(null);
              setShowVoicePicker(true);
            }}
            onCancel={() => setVoiceRoomIdx(null)}
            darkMode={darkMode}
          />
          </>
        );
      }
    }

    return (
      <div className="fi">
        {/* Hidden file inputs — one for camera, one for gallery/files */}
        <CameraModal
          open={inspCam}
          onClose={() => setInspCam(false)}
          onCapture={handleCapturedFiles}
          multiple
          title="Inspection photo"
          maxSize={2560}
          quality={0.88}
        />
        {/* The phone's own camera app: full resolution, its real flash and
            wide (0.5x) lens. One shot per tap; handlePhotoSelect compresses
            and uploads it like any other photo. */}
        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: "none" }}
          onChange={handlePhotoSelect}
        />
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: "none" }}
          onChange={handlePhotoSelect}
        />

        {/* Voice-walk room picker — every room at once with its status, so
            the user picks what to walk next (any order) and can rename a
            room to a custom description before recording it. */}
        {showVoicePicker && (
          <div
            className="sheet-overlay"
            style={{ background: "rgba(0,0,0,.78)", zIndex: 1000 }}
            onClick={() => { setShowVoicePicker(false); setEditingRoomIdx(null); }}
          >
            <div className="cd sheet" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                <h3 style={{ fontSize: 17, fontFamily: "Oswald", display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Icon name="mic" size={15} color="var(--color-success)" /> {tr("insp.chooseNextArea")}
                </h3>
                <button className="bo" onClick={() => { setShowVoicePicker(false); setEditingRoomIdx(null); }} style={{ fontSize: 13, padding: "4px 10px" }}>
                  {tr("insp.doneForNow")}
                </button>
              </div>
              <p className="dim" style={{ fontSize: 13, margin: "0 0 8px" }}>
                {tr("insp.pickerHelp")}
              </p>
              {roomData.map((r, ri) => {
                const st = voiceProcessingStatus[r.name];
                const badge = st === "done" ? "✓" : st === "analyzing" ? "⏳" : st === "failed" ? "✕" : "";
                const badgeColor = st === "done" ? "var(--color-success)" : st === "failed" ? "var(--color-accent-red)" : "#888";
                const editing = editingRoomIdx === ri;
                return (
                  <div key={ri} style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 2px", borderTop: ri === 0 ? "none" : `1px solid ${border}` }}>
                    {editing ? (
                      <input
                        autoFocus
                        defaultValue={r.name}
                        onBlur={(e) => { renameRoom(ri, e.target.value); setEditingRoomIdx(null); }}
                        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                        style={{ flex: 1, fontSize: 14 }}
                      />
                    ) : (
                      <button
                        onClick={() => { setCurrentRoomIdx(ri); setVoiceRoomIdx(ri); setShowVoicePicker(false); setEditingRoomIdx(null); }}
                        style={{ flex: 1, textAlign: "left", background: "transparent", border: "none", color: "inherit", fontSize: 15, cursor: "pointer", padding: 0, display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}
                      >
                        <span style={{ color: badgeColor, width: 18, flexShrink: 0, textAlign: "center" }}>{badge || "·"}</span>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</span>
                      </button>
                    )}
                    <button
                      onClick={() => setEditingRoomIdx(editing ? null : ri)}
                      title={tr("insp.renameArea")}
                      style={{ background: "none", border: "none", cursor: "pointer", padding: 4, flexShrink: 0 }}
                    >
                      <Icon name="edit" size={14} color="#888" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Header */}
        <TopBar title={room.name} icon="search" color="#3ee08f" onBack={() => setStep("rooms")} right={
          <div className="row" style={{ gap: 8 }}>
            {/* Per-room voice walk: tap to open a one-continuous-recording
                + camera + checklist panel for THIS room. AI fills the
                checklist with conditions and notes when you tap Done. */}
            <button
              onClick={() => setVoiceRoomIdx(currentRoomIdx)}
              title="Voice walk this room"
              style={{
                background: "rgba(0,204,102,0.14)",
                border: "1.5px solid rgba(0,204,102,0.85)",
                boxShadow: "0 0 24px -2px rgba(0,204,102,0.5), inset 0 0 22px -8px rgba(0,204,102,0.45)",
                color: "#fff",
                borderRadius: 16,
                padding: "5px 12px",
                fontSize: 15,
                fontFamily: "Oswald",
                letterSpacing: ".04em",
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                cursor: "pointer",
              }}
            >
              <Icon name="mic" size={14} color="#3ee08f" strokeWidth={2.25} />
              {tr("insp.voice")}
            </button>
            <span className="dim" style={{ fontSize: 15, fontFamily: "Oswald" }}>
              {currentRoomIdx + 1} / {roomData.length}
            </span>
          </div>
        } />

        {/* Upload indicator */}
        {uploadCount > 0 && (
          <div style={{ fontSize: 14, color: "var(--color-primary)", textAlign: "center", marginBottom: 6 }}>
            📤 Uploading {uploadCount} photo{uploadCount > 1 ? "s" : ""}...
          </div>
        )}

        {voiceProcessingStatus[roomData[currentRoomIdx]?.name] === "done" && (
          <AiNote text={tr("ai.noteVoice")} style={{ marginBottom: 8 }} />
        )}

        {/* Room jump — tap any room to jump to it. Voice processing
            status (⏳/✓/✕) shows here too so the user can see which
            rooms are still being categorized after leaving VoiceWalk. */}
        <div style={{ display: "flex", gap: 3, marginBottom: 10, overflowX: "auto", paddingBottom: 4 }}>
          {roomData.map((r, ri) => {
            const hasFindings = r.items.some((it) => it.condition !== "S");
            const hasPhotos = r.items.some((it) => it.photos.length > 0);
            const vStatus = voiceProcessingStatus[r.name];
            const statusBadge = vStatus === "analyzing" ? "⏳ "
              : vStatus === "done" ? "✓ "
              : vStatus === "failed" ? "✕ "
              : "";
            return (
              <button
                key={ri}
                onClick={() => setCurrentRoomIdx(ri)}
                style={{
                  padding: "4px 8px", borderRadius: 6, fontSize: 13, whiteSpace: "nowrap",
                  background: ri === currentRoomIdx ? "var(--color-primary)" : "transparent",
                  color: ri === currentRoomIdx ? "#fff" : hasFindings ? "var(--color-warning)" : "#888",
                  border: `1px solid ${ri === currentRoomIdx ? "var(--color-primary)" : border}`,
                  fontFamily: "Oswald", flexShrink: 0,
                }}
              >
                {statusBadge}
                {r.name.length > 10 ? r.name.slice(0, 10) + "…" : r.name}
                {hasPhotos && " 📷"}
              </button>
            );
          })}
          {/* Mid-inspection add — new areas come up all the time once
              you're actually walking the property. */}
          <button
            onClick={() => setAddingArea((v) => !v)}
            title={tr("insp.addAreaTitle")}
            style={{
              padding: "4px 8px", borderRadius: 6, fontSize: 13, whiteSpace: "nowrap",
              background: "transparent", color: "var(--color-primary)",
              border: `1px dashed var(--color-primary)`,
              fontFamily: "Oswald", flexShrink: 0,
            }}
          >
            {tr("insp.addArea")}
          </button>
        </div>

        {/* Add-area input + quick suggestions (unused preset areas for the
            active inspection type) */}
        {addingArea && (
          <div style={{ marginBottom: 10 }}>
            <div className="row">
              <input
                autoFocus
                value={newAreaName}
                onChange={(e) => setNewAreaName(e.target.value)}
                placeholder={tr("insp.newAreaPh")}
                style={{ flex: 1, fontSize: 14 }}
                onKeyDown={(e) => e.key === "Enter" && addAreaMidInspection(newAreaName)}
              />
              <button className="bb" onClick={() => addAreaMidInspection(newAreaName)} style={{ fontSize: 14, padding: "5px 12px" }}>
                {tr("sched.add")}
              </button>
            </div>
            {(() => {
              const unused = activeTypeConfig.suggestedRooms.filter(
                (r) => !roomData.some((x) => x.name.toLowerCase() === r.toLowerCase()),
              );
              return unused.length > 0 ? (
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 6 }}>
                  {unused.map((r) => (
                    <button
                      key={r}
                      onClick={() => addAreaMidInspection(r)}
                      style={{ fontSize: 13, padding: "2px 8px", borderRadius: 12, background: "transparent", color: "var(--color-primary)", border: "1px solid var(--color-primary)", cursor: "pointer" }}
                    >
                      + {r}
                    </button>
                  ))}
                </div>
              ) : null;
            })()}
          </div>
        )}

        {/* Progress bar */}
        <div style={{ height: 3, background: border, borderRadius: 2, marginBottom: 10 }}>
          <div style={{ height: 3, background: "var(--color-primary)", borderRadius: 2, width: `${((currentRoomIdx + 1) / roomData.length) * 100}%`, transition: "width 0.3s" }} />
        </div>

        {/* Room size — W × L auto-calculates sqft. Width/length persist on
            the room so the inputs round-trip when the inspector navigates
            back; sqft is still the source of truth for downstream pricing. */}
        <div className="cd" style={{ marginBottom: 8, padding: 10, display: "flex", alignItems: "center", gap: 8 }}>
          <Icon name="calc" size={14} color="var(--color-primary)" />
          <div style={{ flex: 1 }}>
            <label className="sl">{inspectionType === "fence" ? tr("insp.fenceSize") : "Area Size (W × L)"}</label>
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
              <input
                type="number"
                inputMode="decimal"
                value={room.width || ""}
                placeholder={inspectionType === "fence" ? tr("insp.fenceHeight") : "W"}
                min="0"
                step="0.1"
                style={{ fontSize: 15, width: 70, textAlign: "center" }}
                onChange={(e) => {
                  const w = parseFloat(e.target.value) || 0;
                  setRoomData((prev) =>
                    prev.map((r, ri) => ri === currentRoomIdx
                      ? { ...r, width: w, sqft: w && r.length ? +(w * r.length).toFixed(1) : r.sqft }
                      : r)
                  );
                }}
              />
              <span style={{ fontSize: 16, color: "#888" }}>×</span>
              <input
                type="number"
                inputMode="decimal"
                value={room.length || ""}
                placeholder={inspectionType === "fence" ? tr("insp.fenceLength") : "L"}
                min="0"
                step="0.1"
                style={{ fontSize: 15, width: 70, textAlign: "center" }}
                onChange={(e) => {
                  const l = parseFloat(e.target.value) || 0;
                  setRoomData((prev) =>
                    prev.map((r, ri) => ri === currentRoomIdx
                      ? { ...r, length: l, sqft: r.width && l ? +(r.width * l).toFixed(1) : r.sqft }
                      : r)
                  );
                }}
              />
              <span style={{ fontSize: 13, color: "#888" }}>ft</span>
            </div>
          </div>
          {inspectionType === "fence" ? (room.length || 0) > 0 && (
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: 20, fontFamily: "Oswald", color: "var(--color-primary)", lineHeight: 1 }}>{room.length} ft</div>
              <div className="dim" style={{ fontSize: 10 }}>{room.sqft > 0 ? `${room.sqft} ${tr("insp.fenceFace")}` : tr("insp.fenceRun")}</div>
            </div>
          ) : room.sqft > 0 && (
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: 20, fontFamily: "Oswald", color: "var(--color-primary)", lineHeight: 1 }}>{room.sqft}</div>
              <div className="dim" style={{ fontSize: 10 }}>sq ft</div>
            </div>
          )}
        </div>

        {/* Items */}
        {room.items.map((item, itemIdx) => {
          // Notes visibility: always for non-OK conditions and for the
          // Initial Walkthrough (its structural items are data-capture —
          // age, capacity, brand — worth recording even in good shape);
          // otherwise when the item already has notes or the user tapped
          // "+ Add note".
          // Keyed by room NAME (not index): adding/removing areas
          // mid-inspection shifts indices, and an index key would open
          // the notes field on the wrong room's item after that.
          const noteKey = `${room.name}:${itemIdx}`;
          const showNotes =
            item.condition !== "S" ||
            inspectionType === "initial" ||
            !!(item.notes && item.notes.trim()) ||
            !!openNotes[noteKey];
          return (
          <div
            key={itemIdx}
            className="cd statusstrip"
            style={{
              marginBottom: 6,
              padding: 10,
              ["--c" as any]: CONDITIONS.find((c) => c.code === item.condition)?.color || "#888",
            }}
          >
            {/* Item name (editable for custom items) */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              <input
                value={item.name}
                onChange={(e) => updateItem(currentRoomIdx, itemIdx, "name", e.target.value)}
                style={{
                  background: "transparent",
                  border: "none",
                  fontWeight: 600,
                  fontSize: 15,
                  padding: 0,
                  width: "auto",
                  flex: 1,
                }}
              />
              {/* Photo buttons */}
              <div style={{ display: "flex", gap: 2 }}>
                <button
                  onClick={() => {
                    // Stamp the target synchronously so the capture handler
                    // reads the room/item the user just tapped, even if
                    // another item's button gets tapped first.
                    photoTargetRef.current = { room: currentRoomIdx, item: itemIdx };
                    setInspCam(true);
                  }}
                  disabled={uploadCount > 0}
                  title="Take photo"
                  style={{
                    background: "none",
                    padding: "2px 4px",
                    color: item.photos.length ? "var(--color-success)" : "#888",
                    display: "inline-flex",
                    alignItems: "center",
                  }}
                >
                  <Icon name="camera" size={16} />
                </button>
                <button
                  onClick={() => {
                    // Same synchronous stamp as the camera button.
                    photoTargetRef.current = { room: currentRoomIdx, item: itemIdx };
                    cameraRef.current?.click();
                  }}
                  disabled={uploadCount > 0}
                  title={tr("common.phoneCameraHint")}
                  aria-label={tr("common.phoneCamera")}
                  style={{
                    background: "none",
                    padding: "2px 4px",
                    color: "#888",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 2,
                    fontSize: 11,
                    fontFamily: "Oswald",
                  }}
                >
                  <Icon name="smartphone" size={16} />
                </button>
                <button
                  onClick={() => {
                    // Same synchronous stamp as the camera button.
                    photoTargetRef.current = { room: currentRoomIdx, item: itemIdx };
                    fileRef.current?.click();
                  }}
                  disabled={uploadCount > 0}
                  title="Upload photo"
                  style={{
                    background: "none",
                    padding: "2px 4px",
                    color: "#888",
                    display: "inline-flex",
                    alignItems: "center",
                  }}
                >
                  <Icon name="upload" size={16} />
                </button>
                {item.photos.length > 0 && (
                  <span style={{ fontSize: 15, color: "var(--color-success)", alignSelf: "center" }}>
                    {item.photos.length}
                  </span>
                )}
              </div>
            </div>

            {/* Condition buttons */}
            <div style={{ display: "flex", gap: 4, marginBottom: 6 }}>
              {CONDITIONS.map((c) => (
                <button
                  key={c.code}
                  onClick={() => updateItem(currentRoomIdx, itemIdx, "condition", c.code)}
                  style={{
                    flex: 1,
                    padding: "4px 0",
                    borderRadius: 4,
                    fontSize: 14,
                    fontFamily: "Oswald",
                    background: item.condition === c.code ? c.bg : "transparent",
                    color: item.condition === c.code ? c.color : "#666",
                    border: `1px solid ${item.condition === c.code ? c.color : border}`,
                    fontWeight: item.condition === c.code ? 700 : 400,
                  }}
                >
                  {tr(inspectionType === "fence" ? `insp.fenceCond${c.code}` : `insp.cond${c.code}`)}
                </button>
              ))}
            </div>

            {/* Notes + quick presets — see showNotes above. */}
            {!showNotes && (
              <button
                onClick={() => setOpenNotes((p) => ({ ...p, [noteKey]: true }))}
                style={{
                  fontSize: 13,
                  padding: "2px 8px",
                  borderRadius: 4,
                  background: "transparent",
                  border: `1px dashed ${border}`,
                  color: "#888",
                  cursor: "pointer",
                }}
              >
                {tr("insp.addNote")}
              </button>
            )}
            {showNotes && (<>
              {/* Quick note presets — tailored to this item type */}
              <div style={{ display: "flex", gap: 3, marginBottom: 4, flexWrap: "wrap" }}>
                {getPresets(item.name).map((preset, _i, allPresets) => (
                  <button
                    key={preset}
                    onClick={() => {
                      const current = (item.notes || "").trim();
                      const lcCurrent = current.toLowerCase();
                      const lcPreset = preset.toLowerCase();
                      // Verbatim already there — no-op (avoid the
                      // "Replace LVP. Replace LVP" duplication).
                      if (lcCurrent.includes(lcPreset)) return;
                      // Pull the chip's "intent" word — the last
                      // non-filler word, usually the material noun
                      // ("carpet" / "LVP" / "tile" / "hardwood").
                      // If the existing notes already mention that
                      // intent (a fragment the user free-typed like
                      // "Replace carpet"), upgrade it to the
                      // canonical chip text instead of appending and
                      // creating "Replace carpet. Replace with carpet".
                      const filler = new Set(["with", "and", "the", "or", "a", "to", "for"]);
                      const significant = (lcPreset.match(/\b[\w/]+\b/g) || []).filter((w) => !filler.has(w));
                      const intent = significant[significant.length - 1] || "";
                      // Only upgrade a free-typed fragment. If the note
                      // already holds another chip ("Replace door" then
                      // "Hole — replace slab"), or several sentences, the
                      // chips stack — never wipe a note the crew built.
                      const holdsChip = allPresets.some((p) => p !== preset && lcCurrent.includes(p.toLowerCase()));
                      if (intent && lcCurrent.includes(intent) && !holdsChip && !current.includes(". ")) {
                        updateItem(currentRoomIdx, itemIdx, "notes", preset);
                        return;
                      }
                      const updated = current ? `${current}. ${preset}` : preset;
                      updateItem(currentRoomIdx, itemIdx, "notes", updated);
                    }}
                    style={{
                      fontSize: 13, padding: "2px 6px", borderRadius: 4,
                      background: "transparent", border: `1px solid ${border}`,
                      color: item.notes?.toLowerCase().includes(preset.toLowerCase()) ? "var(--color-primary)" : "#888",
                      cursor: "pointer",
                    }}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <input
                value={item.notes}
                onChange={(e) => updateItem(currentRoomIdx, itemIdx, "notes", e.target.value)}
                placeholder={item.condition === "S" ? tr("insp.notePh") : tr("insp.issuePh")}
                style={{ fontSize: 14 }}
              />
            </>)}

            {/* Photo thumbnails */}
            {item.photos.length > 0 && (
              <div style={{ display: "flex", gap: 4, marginTop: 6, flexWrap: "wrap" }}>
                {item.photos.map((url, pi) => (
                  <div key={pi} style={{ position: "relative" }}>
                    <img
                      src={url}
                      alt=""
                      style={{
                        width: 48,
                        height: 48,
                        borderRadius: 4,
                        objectFit: "cover",
                        border: `1px solid ${border}`,
                      }}
                    />
                    <span
                      onClick={() => {
                        const newPhotos = item.photos.filter((_, i) => i !== pi);
                        updateItem(currentRoomIdx, itemIdx, "photos", newPhotos);
                      }}
                      style={{
                        position: "absolute",
                        top: -4,
                        right: -4,
                        background: "var(--color-accent-red)",
                        color: "#fff",
                        borderRadius: "50%",
                        width: 14,
                        height: 14,
                        fontSize: 15,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                      }}
                    >
                      ✕
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
          );
        })}

        {/* Add custom item */}
        <button
          className="bo"
          onClick={() => addItemToRoom(currentRoomIdx)}
          style={{ fontSize: 14, padding: "5px 12px", marginBottom: 12 }}
        >
          {tr("insp.addItem")}
        </button>

        {/* Navigation — sticky above the bottom nav so the Next button
            never gets clipped when the user scrolls to the bottom of a
            room with a long item list. */}
        <div className="sb" style={{ display: "flex", gap: 8 }}>
          {currentRoomIdx > 0 && (
            <button
              className="bo"
              onClick={() => setCurrentRoomIdx((prev) => prev - 1)}
              style={{ flex: 1, padding: 10, fontSize: 15 }}
            >
              ← {roomData[currentRoomIdx - 1]?.name}
            </button>
          )}
          {currentRoomIdx < roomData.length - 1 ? (
            <button
              className="bb"
              onClick={() => setCurrentRoomIdx((prev) => prev + 1)}
              style={{ flex: 1, padding: 10, fontSize: 15 }}
            >
              {roomData[currentRoomIdx + 1]?.name} →
            </button>
          ) : (
            <button
              className="bg"
              onClick={() => setStep("review")}
              style={{ flex: 1, padding: 10, fontSize: 15 }}
            >
              {tr("insp.reviewInspection")} →
            </button>
          )}
        </div>
      </div>
    );
  }

  /* ═══════════════════════════════════
     REVIEW
     ═══════════════════════════════════ */
  return (
    <div className="fi">
      <TopBar title="Inspection Review" icon="search" color="#3ee08f" onBack={() => setStep("inspect")} />

      {/* Property */}
      <div className="cd mb">
        <div style={{ fontSize: 15 }}>
          <b>{property}</b>
          {client && <span className="dim"> · {client}</span>}
        </div>
      </div>

      {/* Summary stats */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10, marginBottom: 14 }}>
        <div className="cd" style={{ textAlign: "center" }}>
          <div className="sl">Areas</div>
          <div className="sv" style={{ color: "var(--color-primary)" }}>{roomData.length}</div>
        </div>
        <div className="cd" style={{ textAlign: "center" }}>
          <div className="sl">Findings</div>
          <div className="sv" style={{ color: "var(--color-warning)" }}>{findingsCount}</div>
        </div>
        <div className="cd" style={{ textAlign: "center" }}>
          <div className="sl">Photos</div>
          <div className="sv" style={{ color: "var(--color-success)" }}>{photosCount}</div>
        </div>
      </div>

      {/* Room-by-room summary */}
      {roomData.map((room, ri) => {
        const issues = room.items.filter((it) => it.condition !== "S");
        const roomPhotos = room.items.reduce((s, it) => s + it.photos.length, 0);
        return (
          <div
            key={ri}
            className="cd mb"
            style={{ cursor: "pointer" }}
            onClick={() => { setCurrentRoomIdx(ri); setStep("inspect"); }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <b style={{ fontSize: 15 }}>{room.name}</b>
                <div className="dim" style={{ fontSize: 13 }}>
                  {issues.length} issue{issues.length !== 1 ? "s" : ""}
                  {room.sqft > 0 && ` · ${room.sqft} sqft`}
                  {roomPhotos > 0 && ` · ${roomPhotos} photo${roomPhotos !== 1 ? "s" : ""}`}
                </div>
              </div>
              <div style={{ display: "flex", gap: 3 }}>
                {issues.map((it, i) => (
                  <span
                    key={i}
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: "50%",
                      background: CONDITIONS.find((c) => c.code === it.condition)?.color || "#888",
                    }}
                  />
                ))}
              </div>
            </div>
          </div>
        );
      })}

      {/* Generate / Save button — sticky above the bottom nav so it never
          gets covered when the room list at the top of review scrolls
          long. Edit mode allows saving with zero findings (Bernard might
          mark all rooms OK after a re-walk) so the disabled gate only
          applies to fresh inspections. */}
      <div className="sb">
        <button
          className="bb"
          onClick={handleGenerate}
          disabled={finishBlocked}
          style={{
            width: "100%",
            padding: 14,
            fontSize: 18,
            background: finishBlocked ? "#333" : "var(--color-primary)",
            opacity: finishBlocked ? 0.5 : 1,
          }}
        >
          {pendingVoiceCount > 0
            ? `Analyzing ${pendingVoiceCount} room${pendingVoiceCount === 1 ? "" : "s"}…`
            : isEditing
            ? `💾 Save Changes (${findingsCount} finding${findingsCount === 1 ? "" : "s"})`
            : `✅ Finish Inspection (${findingsCount} findings)`}
        </button>
        {needsAllClear && (
          <label style={{ display: "flex", alignItems: "flex-start", gap: 9, marginTop: 10, fontSize: 15, cursor: "pointer" }}>
            <input type="checkbox" checked={allClear} onChange={(e) => setAllClear(e.target.checked)} style={{ marginTop: 2, width: 22, height: 22, flexShrink: 0 }} />
            <span>{tr("insp.allClear")}</span>
          </label>
        )}
      </div>
    </div>
  );
}
