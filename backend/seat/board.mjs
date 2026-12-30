import * as wire from "ygopro-msg-encode";
import { cardName, effectText, cardType } from "./cards.mjs";

const DECK = 1, HAND = 2, MONSTER = 4, SPELL = 8, GRAVE = 16, BANISHED = 32, EXTRA = 64, MATERIAL = 128;
const positions = { 1: "ATK", 2: "SET_ATK", 4: "DEF", 8: "SET_DEF" };
const codeOf = code => code & 0x7fffffff;
const named = code => code ? { code, name: cardName(code) } : {};
const location = c => [c.controller, c.location, c.sequence];
const isField = zone => zone === MONSTER || zone === SPELL;
const slots = count => Array.from({ length: count }, () => ({}));

function side(info) {
  return {
    [DECK]: slots(info.deckCount), [HAND]: [], [MONSTER]: Array(7).fill(null),
    [SPELL]: Array(8).fill(null), [GRAVE]: [], [BANISHED]: [], [EXTRA]: slots(info.extraCount)
  };
}

function visibleCard(card, zone) {
  if (!card) return null;
  const result = { ...named(card.code) };
  if (card.position && zone !== HAND && zone !== GRAVE) {
    const face = card.position & 5 ? "FACE_UP" : "FACE_DOWN";
    result.position = zone === MONSTER ? positions[card.position] ?? card.position : face;
  }
  if (card.owner != null) result.owner = card.owner;
  for (const key of ["attack", "defense", "level", "rank", "link", "linkMarker", "lscale", "rscale", "status"]) {
    if (card[key] != null && (card[key] !== 0 || ["attack", "defense"].includes(key))) result[key] = card[key];
  }
  if (card.overlayCards?.length) result.materials = card.overlayCards.map(named);
  if (card.counters?.length) result.counters = card.counters;
  if (card.equipCard) result.equippedTo = location(card.equipCard);
  if (card.targetCards?.length) result.targets = card.targetCards.map(location);
  return result;
}

// The submitted list is a multiset. Never expose the .ydk order as the shuffled order.
function inventory(codes) {
  const counts = new Map();
  for (const code of codes) counts.set(code, (counts.get(code) ?? 0) + 1);
  return counts;
}

function changeCount(counts, code, amount) {
  if (!code || !counts) return;
  const count = (counts.get(code) ?? 0) + amount;
  if (count > 0) counts.set(code, count);
  else counts.delete(code);
}

function pile(cards, counts, extra) {
  const result = { count: cards.length };
  const known = [];
  cards.forEach((card, index) => {
    if (card.code && (!extra || card.position & 5 || card.confirmed)) {
      known.push({ fromTop: cards.length - index, ...named(card.code) });
    }
  });
  if (known.length) result.known = known.reverse();
  if (counts) {
    const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
    const list = [...counts].sort(([a], [b]) => a - b).map(([code, copies]) => ({ ...named(code), copies }));
    if (total === cards.length) result.remaining = list;
    else {
      result.candidates = list;
      result.uncertain = true;
    }
  }
  return result;
}

export function createBoard(start, deck) {
  const self = start.playerNumber;
  const sides = [side(start.player0), side(start.player1)];
  const counts = { [DECK]: inventory(deck.main), [EXTRA]: inventory(deck.extra) };
  const chain = [];
  const history = [];
  let sorted;
  let turn = 0, disabled = 0, reversed = false;

  function at(c) {
    return sides[c.controller]?.[c.location]?.[c.sequence];
  }

  function query(player, zone, slot, data) {
    const cards = sides[player][zone];
    if (!cards) return;
    const old = cards[slot];
    // A redacted query retains its original byte length. Only a 4-byte chunk means an empty slot.
    if (data.empty && data.queryLength === 4 && isField(zone)) {
      cards[slot] = null;
      return;
    }
    if (data.empty || (!data.code && player !== self)) {
      const hidden = { position: data.position ?? old?.position ?? (isField(zone) || zone === EXTRA || zone === BANISHED ? 8 : undefined) };
      if (old?.code && (zone !== HAND || old.confirmed)) hidden.code = old.code;
      if (old?.confirmed) hidden.confirmed = true;
      if (old?.owner != null) hidden.owner = old.owner;
      cards[slot] = hidden;
      return;
    }
    const card = { ...old };
    for (const key of ["position", "owner", "attack", "defense", "level", "rank", "link", "linkMarker",
      "lscale", "rscale", "status", "overlayCards", "counters", "equipCard", "targetCards"]) {
      if (data[key] !== undefined) card[key] = data[key];
    }
    if (data.code) card.code = codeOf(data.code);
    if (zone === HAND && player !== self && (data.position & 5)) card.confirmed = false;
    if (zone === HAND && player !== self && !(data.position & 5) && !old?.confirmed) {
      delete card.code;
      delete card.confirmed;
    }
    cards[slot] = card;
  }

  function update(m) {
    const zone = m.location;
    const cards = sides[m.player][zone];
    if (!cards) return;
    m.cards.forEach((data, slot) => query(m.player, zone, slot, data));
    cards.length = m.cards.length;
    if (m.player === self && zone === EXTRA && cards.every(c => c.code)) {
      counts[EXTRA] = inventory(cards.map(c => c.code));
    }
  }

  function remove(c) {
    if (c.location === MATERIAL) {
      const host = sides[c.controller][MONSTER][c.sequence];
      return { code: host?.overlayCards?.splice(c.position, 1)[0] };
    }
    const cards = sides[c.controller]?.[c.location];
    if (!cards) return;
    const old = cards[c.sequence];
    if (isField(c.location)) cards[c.sequence] = null;
    else cards.splice(c.sequence, 1);
    return old;
  }

  function insert(c, card) {
    if (c.location === MATERIAL) {
      const host = sides[c.controller][MONSTER][c.sequence];
      if (host) (host.overlayCards ??= []).splice(c.position, 0, card.code ?? 0);
      return;
    }
    const cards = sides[c.controller]?.[c.location];
    if (!cards) return;
    if (isField(c.location)) cards[c.sequence] = card;
    else cards.splice(c.sequence, 0, card);
  }

  function move(m) {
    const from = m.previous, to = m.current;
    // SortDecktop emits zero-code moves with identical coordinates, not a permutation.
    if (from.location === DECK && !m.code && from.controller === to.controller &&
        to.location === DECK && from.sequence === to.sequence) {
      const card = at(from);
      if (card) card.code = sorted?.get(from.sequence);
      sorted?.delete(from.sequence);
      return;
    }
    sorted = undefined;
    const old = remove(from);
    const code = codeOf(m.code) || old?.code;
    if (from.controller === self) changeCount(counts[from.location], code, -1);
    if (to.controller === self) changeCount(counts[to.location], code, 1);
    const card = { code, position: to.position, owner: old?.owner };
    if (from.location === DECK || from.location === EXTRA) card.owner ??= from.controller;
    if (to.location === MONSTER && from.location === MONSTER) card.overlayCards = old?.overlayCards;
    if (to.location === DECK && !reversed && to.controller !== self && !old?.code) delete card.code;
    if (to.location === HAND && to.controller !== self && code) card.confirmed = true;
    insert(to, card);
  }

  function draw(m) {
    const side = sides[m.player];
    for (const raw of m.cards) {
      const top = side[DECK].pop();
      const code = codeOf(raw) || top?.code;
      if (m.player === self) changeCount(counts[DECK], code, -1);
      side[HAND].push({ code, owner: top?.owner ?? m.player, confirmed: Boolean(code) });
    }
  }

  function reveal(m, zone) {
    m.cards.forEach((entry, i) => {
      const cards = sides[m.player][zone];
      const offset = zone === EXTRA ? cards.filter(c => c.position & 5).length : 0;
      const card = cards[cards.length - 1 - i - offset];
      if (card && entry.code) {
        card.code = codeOf(entry.code);
        card.confirmed = true;
      }
    });
  }

  function swapGrave(player) {
    const side = sides[player];
    const oldDeck = side[DECK];
    side[DECK] = [];
    const deckCodes = [];
    for (const card of side[GRAVE]) {
      const isExtra = card.code && (cardType(card.code) & 0x8040c0);
      if (isExtra) {
        side[EXTRA].unshift({ code: card.code, position: 8 });
        if (player === self) changeCount(counts[EXTRA], card.code, 1);
      } else {
        side[DECK].push({});
        if (card.code) deckCodes.push(card.code);
      }
    }
    if (player === self) counts[DECK] = inventory(deckCodes);
    side[GRAVE] = oldDeck;
  }

  function shuffleSet(m) {
    const old = m.cards.map(pair => at(pair.oldLocation));
    m.cards.forEach((pair, i) => {
      const c = pair.newLocation;
      if (c.location) sides[c.controller][c.location][c.sequence] = { position: 8, overlayCards: old[i]?.overlayCards };
      else {
        const slot = pair.oldLocation;
        sides[slot.controller][slot.location][slot.sequence] = { position: 8 };
      }
    });
  }

  function counter(m, sign) {
    const card = at(m);
    if (!card) return;
    const counters = card.counters ??= [];
    const item = counters.find(c => c.type === m.counterType);
    if (item) item.count += m.count * sign;
    else if (sign > 0) counters.push({ type: m.counterType, count: m.count });
    card.counters = counters.filter(c => c.count > 0);
  }

  function recordChain(m) {
    const link = { index: m.chainCount, ...named(codeOf(m.code)), source: location(m),
      effect: effectText(m.desc), status: "activated" };
    chain.push(link);
  }

  function markChain(m, status) {
    const link = chain.find(c => c.index === m.chainCount);
    if (link && !["negated", "disabled"].includes(link.status)) link.status = status;
  }

  const handlers = [
    [wire.YGOProMsgUpdateData, update],
    [wire.YGOProMsgUpdateCard, m => query(m.controller, m.location, m.sequence, m.card)],
    [wire.YGOProMsgMove, move],
    [wire.YGOProMsgDraw, draw],
    [wire.YGOProMsgNewTurn, () => { turn++; }],
    [wire.YGOProMsgPosChange, m => {
      const card = at(m.card);
      if (card) {
        card.position = m.currentPosition;
        if (m.code) card.code = codeOf(m.code);
      }
    }],
    [wire.YGOProMsgSwap, m => {
      const a = at(m.card1), b = at(m.card2);
      if (!a || !b) return;
      sides[m.card1.controller][m.card1.location][m.card1.sequence] = b;
      sides[m.card2.controller][m.card2.location][m.card2.sequence] = a;
    }],
    [wire.YGOProMsgShuffleDeck, m => { sides[m.player][DECK] = slots(sides[m.player][DECK].length); }],
    [wire.YGOProMsgShuffleHand, m => {
      sides[m.player][HAND] = m.cards.map(code => ({ code: m.player === self ? codeOf(code) : undefined }));
    }],
    [wire.YGOProMsgShuffleExtra, m => {
      const cards = sides[m.player][EXTRA];
      const faceUp = cards.filter(c => c.position & 5);
      const hidden = m.cards.slice(0, m.count - faceUp.length).map(code => ({ code: m.player === self ? codeOf(code) : undefined, position: 8 }));
      sides[m.player][EXTRA] = hidden.concat(faceUp);
    }],
    [wire.YGOProMsgShuffleSetCard, shuffleSet],
    [wire.YGOProMsgSwapGraveDeck, m => swapGrave(m.player)],
    [wire.YGOProMsgReverseDeck, () => {
      reversed = !reversed;
      for (const side of sides) side[DECK].reverse();
    }],
    [wire.YGOProMsgDeckTop, m => {
      const deck = sides[m.player][DECK];
      const card = deck[deck.length - 1 - m.sequence];
      if (card) card.code = codeOf(m.code);
    }],
    [wire.YGOProMsgConfirmDeckTop, m => reveal(m, DECK)],
    [wire.YGOProMsgConfirmExtraTop, m => reveal(m, EXTRA)],
    [wire.YGOProMsgConfirmCards, m => {
      for (const c of m.cards) {
        const card = at(c);
        if (card && c.code) {
          card.code = codeOf(c.code);
          card.confirmed = true;
        }
      }
    }],
    [wire.YGOProMsgFieldDisabled, m => { disabled = m.disabledField >>> 0; }],
    [wire.YGOProMsgAddCounter, m => counter(m, 1)],
    [wire.YGOProMsgRemoveCounter, m => counter(m, -1)],
    [wire.YGOProMsgEquip, m => {
      const card = at(m.equip);
      if (card) card.equipCard = m.target;
    }],
    [wire.YGOProMsgUnequip, m => {
      const card = at(m.card);
      if (card) delete card.equipCard;
    }],
    [wire.YGOProMsgChaining, recordChain],
    [wire.YGOProMsgBecomeTarget, m => {
      const link = chain.at(-1);
      if (!link) return;
      link.targets ??= [];
      for (const target of m.targets) {
        const loc = [target & 255, (target >>> 8) & 255, (target >>> 16) & 255];
        if (!link.targets.some(old => old.every((v, i) => v === loc[i]))) link.targets.push(loc);
      }
    }],
    [wire.YGOProMsgChainSolving, m => markChain(m, "resolving")],
    [wire.YGOProMsgChainSolved, m => markChain(m, "resolved")],
    [wire.YGOProMsgChainNegated, m => markChain(m, "negated")],
    [wire.YGOProMsgChainDisabled, m => markChain(m, "disabled")],
    [wire.YGOProMsgChainEnd, () => {
      if (chain.length) history.push({ turn, links: chain.splice(0) });
      if (history.length > 3) history.shift();
    }]
  ];
  const byType = new Map(handlers.map(([Type, apply]) => [Type.identifier, { Type, apply }]));

  function receive(body) {
    const handler = byType.get(body[0]);
    if (handler) handler.apply(new handler.Type().fromPayload(body));
  }

  function view(player) {
    const side = sides[player];
    const own = player === self;
    const monsters = side[MONSTER];
    const spells = side[SPELL];
    const result = {
      handCount: side[HAND].length,
      deck: pile(side[DECK], own && counts[DECK], false),
      extra: pile(side[EXTRA], own && counts[EXTRA], true),
      monsters: monsters.slice(0, 5).map(c => visibleCard(c, MONSTER)),
      spells: spells.slice(0, 5).map(c => visibleCard(c, SPELL)),
      field: visibleCard(spells[5]),
      grave: side[GRAVE].map(c => visibleCard(c, GRAVE)),
      banished: side[BANISHED].map(c => visibleCard(c, BANISHED))
    };
    if (own) result.hand = side[HAND].map(c => visibleCard(c, HAND));
    else {
      const known = side[HAND].flatMap((card, slot) => card.code ? [{ slot, ...named(card.code) }] : []);
      if (known.length) result.knownHand = known;
    }
    if (spells[6] || spells[7]) result.pendulum = spells.slice(6).map(c => visibleCard(c, SPELL));
    return result;
  }

  function snapshot() {
    const opponent = 1 - self;
    // The two extra monster zones are mirrored across the table.
    const extraZones = [5, 6].map(slot => {
      const own = sides[self][MONSTER][slot];
      const other = sides[opponent][MONSTER][11 - slot];
      if (!own && !other) return null;
      return { controller: own ? self : opponent, ...visibleCard(own ?? other, MONSTER) };
    });
    return { turn, self: view(self), opponent: view(opponent), extraZones, disabled, reversed,
      chain: structuredClone(chain), recentChains: structuredClone(history) };
  }
  return {
    receive, snapshot,
    publicCodeAt(controller, zone, slot) {
      const card = sides[controller]?.[zone]?.[slot];
      if (zone === GRAVE || (isField(zone) && card?.position & 5)) return card?.code;
    },
    get lastChainLink() { return chain.at(-1); },
    positionAt(controller, zone, slot) {
      if (![MONSTER, SPELL, BANISHED, EXTRA].includes(zone)) return;
      return sides[controller]?.[zone]?.[slot]?.position;
    },
    sortedDeck(actions, order) {
      if (!Array.isArray(order) || actions[order[0]]?.action === "KEEP_ORDER") return;
      const cards = order.map(id => actions[id]);
      if (!cards.every(c => c.zone === DECK && c.player === cards[0].player)) return;
      const top = sides[cards[0].player][DECK].length - 1;
      sorted = new Map(cards.map((c, index) => [top - index, c.card]));
    },
    get hand() { return sides[self][HAND].map(c => c.code ?? 0); },
    get opponentHandCount() { return sides[1 - self][HAND].length; }
  };
}
