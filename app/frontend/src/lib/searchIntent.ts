import type { GeocodeSearchResult } from '../types/trip';

export type SearchIntentContext = {
  hasActiveRoute?: boolean;
};

export type SearchIntentExtensionHint = 'directions_from_here' | 'add_stop_to_route';

export type AmbiguousIntentReason =
  | 'single_destination_action'
  | 'multiple_segments'
  | 'unclear_intent';

export type SearchIntent =
  | {
      kind: 'place_search';
      query: string;
      rawInput: string;
    }
  | {
      kind: 'category_near_landmark';
      category: string;
      landmark: string;
      rawInput: string;
    }
  | {
      kind: 'route_plan';
      prompt: string;
      rawInput: string;
      extensionHint?: SearchIntentExtensionHint;
      destinationHint?: string;
    }
  | {
      kind: 'add_stop_without_route';
      prompt: string;
      rawInput: string;
      suggestedPlaceQuery?: string;
    }
  | {
      kind: 'ambiguous';
      rawInput: string;
      cleanedQuery: string;
      reason: AmbiguousIntentReason;
    };

export type CategoryNearLandmarkExtraction = {
  category: string;
  landmark: string;
};

const CATEGORY_PHRASES: readonly string[] = [
  'trung tam thuong mai',
  'cua hang tien loi',
  'convenience store',
  'nha hang sushi',
  'shopping mall',
  'quan tra sua',
  'tiem tra sua',
  'quan ca phe',
  'tiem ca phe',
  'coffee shop',
  'gas station',
  'bai giu xe',
  'bai do xe',
  'quan sushi',
  'tiem sushi',
  'phong kham',
  'truong hoc',
  'khach san',
  'cong vien',
  'nha thuoc',
  'hieu thuoc',
  'tiem thuoc',
  'quay thuoc',
  'benh vien',
  'tram y te',
  'ngan hang',
  'tiem banh',
  'nha sach',
  'hieu sach',
  'sieu thi',
  'nha hang',
  'tien loi',
  'cay xang',
  'tram xang',
  'xang dau',
  'milk tea',
  'tra sua',
  'quan an',
  'quan com',
  'quan pho',
  'quan bun',
  'an uong',
  'cay atm',
  'rut tien',
  'dai hoc',
  'san bay',
  'ben xe',
  'nha ga',
  'ca phe',
  'do xang',
  'gui xe',
  'restaurant',
  'supermarket',
  'convenience',
  'university',
  'bookstore',
  'drugstore',
  'pharmacy',
  'hospital',
  'parking',
  'transit',
  'bakery',
  'coffee',
  'clinic',
  'market',
  'petrol',
  'school',
  'hotel',
  'sushi',
  'cafe',
  'bank',
  'fuel',
  'mall',
  'park',
  'tttm',
  'atm',
  'cho',
  'gas',
];

const CATEGORY_WORD_LISTS: readonly (readonly string[])[] = CATEGORY_PHRASES.map((phrase) =>
  phrase.split(' '),
).sort((a, b) => b.length - a.length);

const LEADING_SEARCH_VERBS: readonly (readonly string[])[] = [
  ['cho', 'toi', 'tim'],
  ['tim', 'kiem'],
  ['search', 'for'],
  ['dia', 'chi'],
  ['vi', 'tri'],
  ['tim'],
  ['kiem'],
  ['xem'],
  ['find'],
  ['search'],
];

const PROXIMITY_CONNECTORS: readonly (readonly string[])[] = [
  ['xung', 'quanh'],
  ['ben', 'canh'],
  ['ke', 'ben'],
  ['sat', 'ben'],
  ['next', 'to'],
  ['close', 'to'],
  ['o', 'gan'],
  ['gan'],
  ['quanh'],
  ['canh'],
  ['near'],
  ['around'],
];

const SELF_REFERENTIAL_LANDMARKS = new Set([
  'day',
  'cho nay',
  'vi tri hien tai',
  'vi tri cua toi',
  'toi',
  'minh',
  'here',
  'me',
  'my location',
  'current location',
]);

const ADMINISTRATIVE_SEGMENT_PATTERN =
  /^(?:quan|q|phuong|p|thanh pho|tp|tphcm|ho chi minh|hcm|thu duc|binh thanh|phu nhuan|tan binh|go vap|binh tan|tan phu|nha be|binh chanh|hoc mon|cu chi|can gio)(?:\s|$)/;

const EXPLICIT_DIRECTIONS_PREFIX_PATTERN =
  /^(?:chi duong|dan duong|tim duong|duong di|lap lo trinh|toi uu lo trinh|len lo trinh|tao lo trinh|directions|navigate|route)\b/;

const ROUTE_ORIGIN_DEST_PATTERN =
  /(?:^|\b(?:xuat phat|bat dau|khoi hanh|di|chay|lo trinh|duong di|duong|chi duong|dan duong|tim duong)\s+)tu\s+.+?\s+(?:den|toi|ve|qua|ghe|ra|sang)\s+\S+/;

const ENGLISH_ORIGIN_DEST_PATTERN = /\bfrom\s+.+?\s+to\s+\S+/;

const FROM_HERE_PHRASES: readonly (readonly string[])[] = [
  ['tu', 'vi', 'tri', 'hien', 'tai'],
  ['tu', 'vi', 'tri', 'cua', 'toi'],
  ['tu', 'cho', 'nay'],
  ['tu', 'day'],
  ['from', 'my', 'current', 'location'],
  ['from', 'current', 'location'],
  ['from', 'my', 'location'],
  ['from', 'here'],
];

const DESTINATION_PREPOSITIONS = new Set(['den', 'toi', 've', 'ra', 'sang', 'to']);

const MULTI_STOP_DESTINATION_CONNECTOR_PATTERN = /\b(?:roi|sau do)\b/;

const MULTI_STOP_SEQUENCE_PATTERN =
  /\b(?:roi den|roi toi|roi ve|roi ghe|roi qua|roi quay lai|roi quay ve|sau do den|sau do toi|sau do ghe|sau do qua|sau do ve|cuoi cung ve|cuoi cung den|cuoi cung toi|quay lai diem xuat phat|quay ve diem xuat phat)\b/;

const VISIT_AND_CONTINUE_PATTERN =
  /\bghe\s+.+?(?:,|;|\b(?:roi|sau do|den|toi|ve|qua)\b)\s*\S+/;

const FOLLOW_UP_ADD_STOP_PATTERN =
  /^(?:(?:cho(?:\s+toi|\s+minh)?|muon|can|hay|giup(?:\s+toi|\s+minh)?)\s+)?(?:(?:them|chen|bo sung)\b|(?:ghe|qua|di)\s+them\s+\S+|(?:ghe|qua)\s+.+?\s+(?:nua|them)(?:\s+(?:nhe|nha|di|voi|duoc khong))?$|(?:ghe|qua)\s+.+?\s+(?:truoc|sau)(?:\s+khi(?:\s+(?:den|toi|ve|qua|roi|di))?)?\s+\S+|ghe\s+(?:them\s+)?(?:mot\s+)?diem\b)|(?:\b(?:them|bo sung)\s+.+?\s+vao\s+(?:tuyen|lo trinh|chuyen di)\b)|^(?:please\s+)?(?:add|insert)\s+(?:a\s+)?(?:stop\b|.+?\s+(?:to\s+(?:the\s+)?(?:route|trip)|before\s+\S+|after\s+\S+))/;

const FULL_ROUTE_START_PREFIX_PATTERN =
  /^(?:xuat phat|bat dau|khoi hanh|tu\s+\S+|di\s+tu\s+\S+|chay\s+tu\s+\S+|chi duong|dan duong|tim duong|duong di|lap lo trinh|toi uu lo trinh|len lo trinh|tao lo trinh|from\s+\S+)/;

const BARE_ADD_STOP_PLACEHOLDER_PATTERN =
  /^(?:diem|diem dung|diem ghe|mot diem|mot diem dung|mot diem ghe|stop|a stop)(?:\s+(?:moi|nua|them|vao\s+(?:tuyen|lo trinh|chuyen di)))?$/;

const SINGLE_ACTION_PREFIXES: readonly (readonly string[])[] = [
  ['muon', 'di', 'den'],
  ['muon', 'di', 'toi'],
  ['muon', 'di', 'ghe'],
  ['muon', 'di'],
  ['can', 'di'],
  ['di', 'den'],
  ['di', 'toi'],
  ['di', 'qua'],
  ['di', 'ghe'],
  ['go', 'to'],
  ['visit'],
  ['di'],
  ['toi'],
  ['den'],
  ['ghe'],
];

const UNCLEAR_PLANNING_PATTERN =
  /\b(?:lich trinh|hanh trinh|chuyen di|di choi|tham quan|cuoi tuan|chieu nay|sang nay|toi nay|hom nay|di dau)\b/;

export function stripVietnameseAccents(text: string): string {
  const mapped = text.replace(/đ/g, 'd').replace(/Đ/g, 'D');
  return mapped.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

export function cleanQueryText(text: string): string {
  return text
    .trim()
    .replace(/[.!?,;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeIntentText(text: string): string {
  return stripVietnameseAccents(cleanQueryText(text))
    .toLowerCase()
    .replace(/[^a-z0-9/\s->]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeWords(cleaned: string): { rawWords: string[]; normWords: string[] } {
  const rawWords = cleaned.split(/\s+/).filter(Boolean);
  const normWords = rawWords.map((word) =>
    stripVietnameseAccents(word)
      .toLowerCase()
      .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ''),
  );
  return { rawWords, normWords };
}

function matchPrefixWords(
  words: readonly string[],
  startIndex: number,
  candidates: readonly (readonly string[])[],
): number {
  for (const candidate of candidates) {
    if (startIndex + candidate.length > words.length) {
      continue;
    }
    let matched = true;
    for (let i = 0; i < candidate.length; i += 1) {
      if (words[startIndex + i] !== candidate[i]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return candidate.length;
    }
  }
  return 0;
}

function stripLeadingPrefix(
  rawWords: readonly string[],
  normWords: readonly string[],
  prefixes: readonly (readonly string[])[],
): { rawWords: string[]; normWords: string[]; stripped: boolean } {
  const matchedLen = matchPrefixWords(normWords, 0, prefixes);
  if (matchedLen > 0 && matchedLen < rawWords.length) {
    return {
      rawWords: rawWords.slice(matchedLen),
      normWords: normWords.slice(matchedLen),
      stripped: true,
    };
  }
  return {
    rawWords: [...rawWords],
    normWords: [...normWords],
    stripped: false,
  };
}

function isSingleDestinationCandidate(destination: string): boolean {
  if (!destination) {
    return false;
  }
  const normalizedDest = normalizeIntentText(destination);
  if (
    !normalizedDest ||
    SELF_REFERENTIAL_LANDMARKS.has(normalizedDest) ||
    hasArrowSeparatedStops(destination) ||
    MULTI_STOP_SEQUENCE_PATTERN.test(normalizedDest) ||
    VISIT_AND_CONTINUE_PATTERN.test(normalizedDest) ||
    MULTI_STOP_DESTINATION_CONNECTOR_PATTERN.test(normalizedDest) ||
    looksLikeMultipleAmbiguousSegments(destination)
  ) {
    return false;
  }
  return true;
}

function extractDirectionsFromHereDestination(cleaned: string): string | undefined {
  const { rawWords, normWords } = tokenizeWords(cleaned);
  if (normWords.length < 3) {
    return undefined;
  }

  let fromStart = -1;
  let fromLen = 0;
  for (let i = 0; i < normWords.length; i += 1) {
    const matchedLen = matchPrefixWords(normWords, i, FROM_HERE_PHRASES);
    if (matchedLen > 0) {
      fromStart = i;
      fromLen = matchedLen;
      break;
    }
  }

  if (fromStart === -1) {
    return undefined;
  }

  const afterFrom = fromStart + fromLen;
  if (afterFrom < normWords.length && DESTINATION_PREPOSITIONS.has(normWords[afterFrom])) {
    const candidate = cleanQueryText(rawWords.slice(afterFrom + 1).join(' '));
    return isSingleDestinationCandidate(candidate) ? candidate : undefined;
  }

  // Handle trailing origin phrases such as "Chỉ đường đến Landmark 81 từ đây".
  if (afterFrom === normWords.length) {
    for (let i = 0; i < fromStart; i += 1) {
      if (DESTINATION_PREPOSITIONS.has(normWords[i]) && i + 1 < fromStart) {
        const candidate = cleanQueryText(rawWords.slice(i + 1, fromStart).join(' '));
        return isSingleDestinationCandidate(candidate) ? candidate : undefined;
      }
    }
  }

  return undefined;
}

export function extractCategoryNearLandmark(
  rawInput: string,
): CategoryNearLandmarkExtraction | null {
  const cleaned = cleanQueryText(rawInput);
  if (!cleaned) {
    return null;
  }

  const initialTokens = tokenizeWords(cleaned);
  const { rawWords, normWords } = stripLeadingPrefix(
    initialTokens.rawWords,
    initialTokens.normWords,
    LEADING_SEARCH_VERBS,
  );

  const categoryLen = matchPrefixWords(normWords, 0, CATEGORY_WORD_LISTS);
  if (categoryLen === 0) {
    return null;
  }

  const connectorLen = matchPrefixWords(normWords, categoryLen, PROXIMITY_CONNECTORS);
  if (connectorLen === 0) {
    return null;
  }

  const landmarkStart = categoryLen + connectorLen;
  if (landmarkStart >= rawWords.length) {
    return null;
  }

  const landmark = cleanQueryText(rawWords.slice(landmarkStart).join(' '));
  const normalizedLandmark = normalizeIntentText(landmark);
  if (!normalizedLandmark || SELF_REFERENTIAL_LANDMARKS.has(normalizedLandmark)) {
    return null;
  }

  const category = cleanQueryText(rawWords.slice(0, categoryLen).join(' '));
  if (!category) {
    return null;
  }

  return { category, landmark };
}

function hasArrowSeparatedStops(rawText: string): boolean {
  const segments = rawText
    .split(/->|→/)
    .map((part) => cleanQueryText(part))
    .filter(Boolean);
  return segments.length >= 2;
}

function looksLikeMultipleAmbiguousSegments(cleaned: string): boolean {
  const semicolonParts = cleaned
    .split(';')
    .map((part) => cleanQueryText(part))
    .filter(Boolean);
  if (semicolonParts.length >= 2) {
    return semicolonParts.every(
      (segment) => !ADMINISTRATIVE_SEGMENT_PATTERN.test(normalizeIntentText(segment)),
    );
  }

  const { normWords } = tokenizeWords(cleaned);
  const conjunctionIndex = normWords.findIndex((word) => word === 'va' || word === 'voi');
  if (conjunctionIndex <= 0 || conjunctionIndex >= normWords.length - 1) {
    return false;
  }

  const leftNorm = normWords.slice(0, conjunctionIndex).join(' ');
  const rightNorm = normWords.slice(conjunctionIndex + 1).join(' ');
  if (
    !leftNorm ||
    !rightNorm ||
    ADMINISTRATIVE_SEGMENT_PATTERN.test(leftNorm) ||
    ADMINISTRATIVE_SEGMENT_PATTERN.test(rightNorm)
  ) {
    return false;
  }

  // Require at least two tokens on at least one side so short single-entity names stay place searches.
  return conjunctionIndex >= 2 || normWords.length - conjunctionIndex - 1 >= 2;
}

function extractSuggestedPlaceFromAddStop(cleaned: string): string | undefined {
  let candidate = cleaned;
  candidate = candidate.replace(
    /^(?:(?:cho(?:\s+tôi|\s+mình|\s+toi|\s+minh)?|muốn|muon|cần|can|hãy|hay|giúp(?:\s+tôi|\s+mình|\s+toi|\s+minh)?)\s+)?(?:thêm|them|chèn|chen|bổ sung|bo sung|ghé thêm|ghe them|ghé|ghe|qua thêm|qua them|qua|đi thêm|di them|please\s+add|add|insert)\s+/i,
    '',
  );
  candidate = candidate.replace(
    /^(?:một\s+|mot\s+)?(?:điểm dừng|diem dung|điểm ghé|diem ghe|điểm|diem|stop)\s+/i,
    '',
  );
  candidate = candidate.replace(
    /\s+(?:vào|vao)\s+(?:tuyến|tuyen|lộ trình|lo trinh|chuyến đi|chuyen di).*$/i,
    '',
  );
  candidate = candidate.replace(
    /\s+(?:trước|truoc|sau)(?:\s+khi(?:\s+(?:đến|den|tới|toi|về|ve|qua|rời|roi|đi|di))?)?\s+.+$/i,
    '',
  );
  candidate = candidate.replace(
    /\s+(?:nữa|nua|thêm|them)(?:\s+(?:nhé|nhe|nha|đi|di|với|voi|được không|duoc khong))?$/i,
    '',
  );
  candidate = candidate.replace(
    /\s+(?:to\s+(?:the\s+)?(?:route|trip)|before\s+.+|after\s+.+)$/i,
    '',
  );
  candidate = cleanQueryText(candidate);
  const normalizedCandidate = normalizeIntentText(candidate);
  if (
    !normalizedCandidate ||
    BARE_ADD_STOP_PLACEHOLDER_PATTERN.test(normalizedCandidate) ||
    SELF_REFERENTIAL_LANDMARKS.has(normalizedCandidate)
  ) {
    return undefined;
  }
  return candidate;
}

export function classifySearchIntent(
  rawInput: string,
  context: SearchIntentContext = {},
): SearchIntent {
  const trimmed = rawInput.trim();
  const cleaned = cleanQueryText(rawInput);
  if (!cleaned) {
    return { kind: 'place_search', query: '', rawInput };
  }

  const normalized = normalizeIntentText(cleaned);

  const isExplicitNewRoute =
    hasArrowSeparatedStops(cleaned) ||
    FULL_ROUTE_START_PREFIX_PATTERN.test(normalized) ||
    EXPLICIT_DIRECTIONS_PREFIX_PATTERN.test(normalized) ||
    ROUTE_ORIGIN_DEST_PATTERN.test(normalized) ||
    ENGLISH_ORIGIN_DEST_PATTERN.test(normalized) ||
    MULTI_STOP_SEQUENCE_PATTERN.test(normalized);

  const matchesFollowUpAddStop =
    !isExplicitNewRoute && FOLLOW_UP_ADD_STOP_PATTERN.test(normalized);

  if (matchesFollowUpAddStop) {
    if (context.hasActiveRoute) {
      return {
        kind: 'route_plan',
        prompt: trimmed,
        rawInput,
        extensionHint: 'add_stop_to_route',
      };
    }
    const suggestedPlaceQuery = extractSuggestedPlaceFromAddStop(cleaned);
    return {
      kind: 'add_stop_without_route',
      prompt: trimmed,
      rawInput,
      ...(suggestedPlaceQuery ? { suggestedPlaceQuery } : {}),
    };
  }

  const isMultiStopPrompt =
    hasArrowSeparatedStops(cleaned) ||
    MULTI_STOP_SEQUENCE_PATTERN.test(normalized) ||
    VISIT_AND_CONTINUE_PATTERN.test(normalized);

  const directionsFromHereDestination = !isMultiStopPrompt
    ? extractDirectionsFromHereDestination(cleaned)
    : undefined;

  const isDirectionsFromHere =
    directionsFromHereDestination !== undefined &&
    (EXPLICIT_DIRECTIONS_PREFIX_PATTERN.test(normalized) ||
      ROUTE_ORIGIN_DEST_PATTERN.test(normalized) ||
      ENGLISH_ORIGIN_DEST_PATTERN.test(normalized));

  if (
    isMultiStopPrompt ||
    EXPLICIT_DIRECTIONS_PREFIX_PATTERN.test(normalized) ||
    ROUTE_ORIGIN_DEST_PATTERN.test(normalized) ||
    ENGLISH_ORIGIN_DEST_PATTERN.test(normalized)
  ) {
    const extensionHint: SearchIntentExtensionHint | undefined = isDirectionsFromHere
      ? 'directions_from_here'
      : undefined;

    return {
      kind: 'route_plan',
      prompt: trimmed,
      rawInput,
      ...(extensionHint ? { extensionHint } : {}),
      ...(isDirectionsFromHere ? { destinationHint: directionsFromHereDestination } : {}),
    };
  }

  const nearbyMatch = extractCategoryNearLandmark(cleaned);
  if (nearbyMatch) {
    return {
      kind: 'category_near_landmark',
      category: nearbyMatch.category,
      landmark: nearbyMatch.landmark,
      rawInput,
    };
  }

  const tokens = tokenizeWords(cleaned);
  const explicitSearch = stripLeadingPrefix(
    tokens.rawWords,
    tokens.normWords,
    LEADING_SEARCH_VERBS,
  );
  if (explicitSearch.stripped && !UNCLEAR_PLANNING_PATTERN.test(normalized)) {
    return {
      kind: 'place_search',
      query: cleanQueryText(explicitSearch.rawWords.join(' ')),
      rawInput,
    };
  }

  const singleAction = stripLeadingPrefix(
    tokens.rawWords,
    tokens.normWords,
    SINGLE_ACTION_PREFIXES,
  );
  if (singleAction.stripped) {
    return {
      kind: 'ambiguous',
      rawInput,
      cleanedQuery: cleanQueryText(singleAction.rawWords.join(' ')),
      reason: 'single_destination_action',
    };
  }

  if (looksLikeMultipleAmbiguousSegments(cleaned)) {
    return {
      kind: 'ambiguous',
      rawInput,
      cleanedQuery: cleaned,
      reason: 'multiple_segments',
    };
  }

  if (UNCLEAR_PLANNING_PATTERN.test(normalized)) {
    return {
      kind: 'ambiguous',
      rawInput,
      cleanedQuery: cleaned,
      reason: 'unclear_intent',
    };
  }

  return {
    kind: 'place_search',
    query: cleaned,
    rawInput,
  };
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number): number => (deg * Math.PI) / 180;
  const earthRadiusMeters = 6_371_000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadiusMeters * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function isConfidentSinglePlaceMatch(result: GeocodeSearchResult): boolean {
  if (!result.resolved || !result.best_match || result.needs_disambiguation) {
    return false;
  }

  if (result.candidates.length <= 1) {
    return true;
  }

  const first = result.best_match;
  const runnerUp = result.candidates.find(
    (candidate) =>
      candidate.id !== first.id || candidate.lat !== first.lat || candidate.lng !== first.lng,
  );
  if (!runnerUp) {
    return true;
  }

  const confidenceGap = first.confidence - runnerUp.confidence;
  const sameNormalizedName =
    normalizeIntentText(first.name) === normalizeIntentText(runnerUp.name);
  const distanceApartMeters = haversineMeters(first.lat, first.lng, runnerUp.lat, runnerUp.lng);

  // Separate locations with identical names should be chosen explicitly by the user.
  if (sameNormalizedName && confidenceGap <= 0.05 && distanceApartMeters > 150) {
    return false;
  }

  // Close competing matches below high confidence require disambiguation.
  if (first.confidence < 0.85 && confidenceGap <= 0.05) {
    return false;
  }

  return true;
}
