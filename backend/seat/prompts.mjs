import * as wire from "ygopro-msg-encode";
import { cardName, effectText, labelAction } from "./cards.mjs";

const invalid = () => { throw new Error("Invalid selection"); };
const card = (c, action = "SELECT") => ({
  action, card: c.code & 0x7fffffff, player: c.controller, zone: c.location, slot: c.sequence,
  ...(c.subsequence ? { subslot: c.subsequence } : {})
});
const single = (kind, actions, encode) => ({ kind, actions, encode: ids => {
  if (ids.length !== 1) invalid();
  return encode(ids[0]);
}});

function commands(m, battle) {
  const types = battle ? wire.BattleCmdType : wire.IdleCmdType;
  const groups = battle ? [
    ["ACTIVATE", m.activatableCards], ["ATTACK", m.attackableCards]
  ] : [
    ["SUMMON", m.summonableCards], ["SPSUMMON", m.spSummonableCards],
    ["REPOS", m.reposableCards], ["MSET", m.msetableCards],
    ["SSET", m.ssetableCards], ["ACTIVATE", m.activatableCards]
  ];
  const actions = [], values = [];
  for (const [action, cards] of groups) {
    cards.forEach((c, index) => {
      actions.push({ ...card(c, action), effect: c.desc, direct: c.directAttack });
      values.push([types[action], wire.IndexResponse(index)]);
    });
  }
  for (const [action, allowed] of [
    ["TO_BP", m.canBp], ["TO_M2", m.canM2], ["TO_EP", m.canEp], ["SHUFFLE", m.canShuffle]
  ]) {
    if (allowed) {
      actions.push({ action });
      values.push([types[action]]);
    }
  }
  return single(battle ? "battle" : "main", actions, id => m.prepareResponse(...values[id]));
}

function selectCards(m, tribute) {
  const actions = m.cards.map(c => ({ ...card(c), tribute: c.releaseParam }));
  if (!m.min) actions.push({ action: "DONE" });
  if (m.cancelable) actions.push({ action: "CANCEL" });
  return {
    kind: tribute ? "tribute" : "card", min: m.min, max: m.max, actions,
    encode(ids) {
      if (ids.length === 1 && actions[ids[0]].action === "CANCEL") return m.prepareResponse(null);
      if (ids.length === 1 && actions[ids[0]].action === "DONE") ids = [];
      if (ids.some(i => i >= m.count) || ids.length > m.max) invalid();
      const total = tribute ? ids.reduce((sum, i) => sum + m.cards[i].releaseParam, 0) : ids.length;
      if (total < m.min) invalid();
      return m.prepareResponse(ids.map(wire.IndexResponse));
    }
  };
}

function places(m, disfield) {
  const options = m.getSelectablePlaces().filter(p => p.location !== 4 || p.sequence < 7);
  const actions = options.map(p => ({ action: "PLACE", player: p.player, zone: p.location, slot: p.sequence }));
  if (!m.count) actions.push({ action: "CANCEL" });
  return {
    kind: disfield ? "disfield" : "place", count: m.count || 1, actions,
    encode(ids) {
      if (ids.length !== (m.count || 1)) invalid();
      if (!m.count && ids[0] === options.length) return Uint8Array.of(m.player, 0, 0);
      const selected = ids.map(i => options[i]);
      const extra = selected.filter(p => p.location === 4 && p.sequence >= 5)
        .map(p => p.player ? 11 - p.sequence : p.sequence);
      if (new Set(extra).size !== extra.length) invalid();
      return m.prepareResponse(selected);
    }
  };
}

function sumValues(c) {
  const v = c.opParam >>> 0;
  if (v & 0x80000000) return [v & 0x7fffffff];
  return v >>> 16 ? [v & 65535, v >>> 16] : [v & 65535];
}

function selectSum(m) {
  const describe = c => ({ ...card(c), values: sumValues(c) });
  return {
    kind: "sum", target: m.sumVal, overflow: Boolean(m.mode), min: m.min,
    max: m.mode ? undefined : m.max, required: m.mustSelectCards.map(describe),
    actions: m.cards.map(describe),
    encode(ids) {
      const values = [...m.mustSelectCards, ...ids.map(i => m.cards[i])].map(sumValues);
      if (m.mode) {
        const minima = values.map(v => Math.min(...v));
        if (!values.length || values.reduce((s, v) => s + Math.max(...v), 0) < m.sumVal ||
            minima.reduce((s, v) => s + v, 0) - Math.min(...minima) >= m.sumVal) invalid();
      } else {
        if (ids.length < m.min || ids.length > m.max) invalid();
        let sums = new Set([0]);
        for (const v of values) {
          const next = new Set();
          for (const s of sums) for (const n of v) if (s + n <= m.sumVal) next.add(s + n);
          sums = next;
        }
        if (!sums.has(m.sumVal)) invalid();
      }
      return Uint8Array.of(values.length, ...m.mustSelectCards.map(() => 0), ...ids);
    }
  };
}

function bits(m, race) {
  const mask = race ? m.availableRaces : m.availableAttributes;
  const actions = [];
  for (let i = 0; i < 32; i++) {
    if (mask & (1 << i)) actions.push({ action: "ANNOUNCE", bit: 2 ** i, name: effectText((race ? 1020 : 1010) + i) });
  }
  return {
    kind: race ? "race" : "attribute", count: m.count, actions,
    encode(ids) {
      if (ids.length !== m.count) invalid();
      return m.prepareResponse(ids.reduce((mask, i) => mask | actions[i].bit, 0));
    }
  };
}

function selectChain(m) {
  const actions = m.chains.map(c => ({ ...card(c, "CHAIN"), effect: c.desc, forced: Boolean(c.forced) }));
  if (!m.chains.some(c => c.forced)) actions.push({ action: "PASS" });
  return {
    ...single("chain", actions, i => m.prepareResponse(i === m.count ? null : wire.IndexResponse(i))),
    specialCount: m.specialCount,
    timing: { self: m.hint0 >>> 0, opponent: m.hint1 >>> 0 }
  };
}

function toggle(m) {
  const actions = [...m.selectableCards.map(c => card(c)), ...m.unselectableCards.map(c => card(c, "UNSELECT"))];
  const count = actions.length;
  if (m.finishable) actions.push({ action: "DONE" });
  if (m.cancelable) actions.push({ action: "CANCEL" });
  return { ...single("toggle", actions, i => m.prepareResponse(i >= count ? null : wire.IndexResponse(i))), min: m.min, max: m.max };
}

function counters(m) {
  return {
    kind: "counter", counterType: m.counterType, count: m.counterCount,
    actions: m.cards.map(c => ({ ...card(c, "ALLOCATE"), available: c.counterCount })),
    encode(counts) {
      if (counts.length !== m.count || counts.some((n, i) => n > m.cards[i].counterCount) ||
          counts.reduce((a, b) => a + b, 0) !== m.counterCount) invalid();
      return m.prepareResponse(counts.map((count, index) => ({ card: wire.IndexResponse(index), count })));
    }
  };
}

function sort(m) {
  return {
    kind: "sort", actions: [...m.cards.map(c => card(c, "ORDER")), { action: "KEEP_ORDER" }],
    encode(ids) {
      if (ids.length === 1 && ids[0] === m.count) return m.prepareResponse(null);
      if (ids.length !== m.count || ids.includes(m.count)) invalid();
      // The wire uses the destination of each original card, not the ordered source indices.
      return Uint8Array.from(m.cards, (_, i) => ids.indexOf(i));
    }
  };
}

function confirm(m, effect) {
  const details = effect ? card(m, "YES") : { action: "YES" };
  return single(effect ? "effect" : "yesno", [{ ...details, effect: m.desc }, { action: "NO" }],
    i => m.prepareResponse(i === 0));
}

const handlers = [
  [wire.YGOProMsgSelectBattleCmd, m => commands(m, true)],
  [wire.YGOProMsgSelectIdleCmd, m => commands(m, false)],
  [wire.YGOProMsgSelectEffectYn, m => confirm(m, true)],
  [wire.YGOProMsgSelectYesNo, m => confirm(m, false)],
  [wire.YGOProMsgSelectOption, m => single("option", m.options.map(effect => ({ action: "OPTION", effect })),
    index => m.prepareResponse(wire.IndexResponse(index)))],
  [wire.YGOProMsgSelectCard, m => selectCards(m, false)],
  [wire.YGOProMsgSelectChain, selectChain],
  [wire.YGOProMsgSelectPlace, m => places(m, false)],
  [wire.YGOProMsgSelectPosition, m => {
    const actions = [1, 2, 4, 8].filter(bit => m.positions & bit)
      .map(position => ({ action: "POSITION", card: m.code, position }));
    return single("position", actions, i => m.prepareResponse(actions[i].position));
  }],
  [wire.YGOProMsgSelectTribute, m => selectCards(m, true)],
  [wire.YGOProMsgSelectCounter, counters],
  [wire.YGOProMsgSelectSum, selectSum],
  [wire.YGOProMsgSelectDisField, m => places(m, true)],
  [wire.YGOProMsgSortCard, sort],
  [wire.YGOProMsgSelectUnselectCard, toggle],
  [wire.YGOProMsgAnnounceRace, m => bits(m, true)],
  [wire.YGOProMsgAnnounceAttrib, m => bits(m, false)],
  [wire.YGOProMsgAnnounceCard, m => {
    const [code, operation] = m.opcodes;
    const exact = m.opcodes.length === 2 && operation === wire.OcgcoreCommonConstants.OPCODE_ISCODE;
    // Announcements take a card code, including when there is only one legal choice.
    const actions = exact && cardName(code) ? [{ id: code, action: "ANNOUNCE", card: code }] : [];
    return {
      kind: "announce-card", opcodes: m.opcodes, actions,
      encode(ids) {
        if (ids.length !== 1 || (exact && ids[0] !== code) || !cardName(ids[0])) invalid();
        return m.prepareResponse(ids[0]);
      }
    };
  }],
  [wire.YGOProMsgAnnounceNumber, m => single("number", m.numbers.map(number => ({ action: "NUMBER", number })),
    index => m.prepareResponse(wire.IndexResponse(index)))]
];
const byType = new Map(handlers.map(([Type, build]) => [Type.identifier, { Type, build }]));

const zones = { 1: "卡组", 2: "手牌", 4: "怪兽区", 8: "魔陷区", 16: "墓地", 32: "除外区", 64: "额外卡组" };
const positions = { 1: "表侧攻击", 2: "里侧攻击", 4: "表侧守备", 8: "里侧守备" };

function describeAction(action, player, positionAt, publicCodeAt, placement) {
  if (!action.card && ["SELECT", "UNSELECT"].includes(action.action) && [4, 8, 16].includes(action.zone)) {
    const code = publicCodeAt?.(action.player, action.zone, action.slot);
    if (code) action = { ...action, card: code, cardSource: "public-board" };
  }
  const result = labelAction(action);
  if (action.action === "POSITION") {
    const side = placement ? (placement.player === player ? "己方" : "对方") : "未知";
    return { ...result, side, positionName: positions[action.position] };
  }
  const { player: controller, zone, slot, subslot } = action;
  if (controller !== 0 && controller !== 1) return result;
  const side = controller === player ? "己方" : "对方";
  const base = zone & 0x7f;
  let location = zones[base] ?? "区域" + zone;
  if (base === 4 && slot >= 5) {
    const localSlot = controller === player ? slot : 11 - slot;
    location = (localSlot === 5 ? "左" : "右") + "额外怪兽区";
  } else if (base === 8 && slot === 5) {
    location = "场地区";
  } else if (base === 8 && slot >= 6) {
    location = (slot === 6 ? "左" : "右") + "灵摆区";
  } else if (base === 4 || base === 8 || base === 2) {
    location += slot + 1;
  } else if (slot !== undefined) {
    location += "[序号" + slot + "]";
  }
  if (zone & 128) location += "·超量素材" + ((subslot ?? 0) + 1);
  const position = action.action === "PLACE" ? undefined : positionAt?.(controller, zone, slot);
  const face = base === 4 ? positions[position] : position ? (position & 5 ? "表侧" : "里侧") : undefined;
  const where = side + location + (face ? "·" + face : "");
  return { ...result, side, where };
}

export function decodePrompt(body, player, positionAt, publicCodeAt, placement) {
  const handler = byType.get(body[0]);
  if (!handler) return;
  const message = new handler.Type().fromPayload(body);
  if (message.player !== player) return;
  const { encode, ...prompt } = handler.build(message);
  const describe = action => describeAction(action, player, positionAt, publicCodeAt, placement);
  if (prompt.required) prompt.required = prompt.required.map(describe);
  prompt.actions = prompt.actions.map((a, id) => ({ id, ...describe(a) }));
  if (prompt.kind === "card") {
    const targets = prompt.actions.filter(a => a.action === "SELECT");
    if (targets.length && targets.every(a => a.side === "己方" && [4, 8].includes(a.zone))) {
      prompt.warning = "所有可选目标都在己方场上";
    }
  }
  return {
    prompt,
    encode(selection) {
      const ids = Array.isArray(selection) ? selection : [selection];
      if (ids.some(i => !Number.isSafeInteger(i) || i < 0)) invalid();
      if (prompt.kind !== "counter" && new Set(ids).size !== ids.length) invalid();
      if (prompt.kind !== "announce-card" && prompt.kind !== "counter" && ids.some(i => !prompt.actions[i])) invalid();
      return encode(ids);
    }
  };
}
