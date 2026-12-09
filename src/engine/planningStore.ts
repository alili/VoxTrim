import {
  EpisodeLifecycleStage,
  EpisodePlan,
  EpisodeTitleTemplateItem,
  InterviewMapBranch,
  InterviewMapBranchTone,
  InterviewMapData,
  InterviewMapNode,
  InterviewMapTrack,
  PersonProfile,
  PersonRole,
  PlanInterviewTips,
  PlanLastOperation,
  PlanMaterialItem,
  PlanQuestionItem,
  PlanQuestionStage,
  PlanTopicSuggestion,
  PlanningStudioState,
  RssEpisodeItem,
  RssShowInfo,
  ShowProfile,
} from '../types/planningAndPublish';
import { LiveSessionPrep } from '../types/liveSession';
import { ShownotesGuest, SpeakerTrack, WorkspaceLayoutMode } from '../types/podcast';

export const PLANNING_STUDIO_STORAGE_KEY = 'podcraft.planningStudio.v1';
export const PLANNING_LIVE_PREP_HANDOFF_KEY = 'podcraft.planningToLivePrep.v1';

const PERSON_AVATAR_COLORS = [
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#8b5cf6',
  '#ec4899',
  '#06b6d4',
];

export const PERSON_ROLE_LABELS: Record<PersonRole, string> = {
  host: '主播',
  co_host: '主播',
  guest: '嘉宾',
};

export const QUESTION_STAGE_LABELS: Record<PlanQuestionStage, string> = {
  warmup: '破冰开场',
  core: '核心深挖',
  counterpoint: '观点碰撞',
  closing: '收尾金句',
};

export const INTERVIEW_MAP_TRACK_COLORS = [
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#8b5cf6',
  '#ec4899',
];

export const INTERVIEW_MAP_BRANCH_TONE_LABELS: Record<InterviewMapBranchTone, string> = {
  deepen: '深挖细节',
  pivot: '话题转折',
  counter: '观点碰撞',
  story: '案例故事',
};

export function createEmptyInterviewMapBranch(
  partial?: Partial<InterviewMapBranch>
): InterviewMapBranch {
  return {
    id: partial?.id || `br_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    label: partial?.label ?? '如果嘉宾提及关键转折或争议',
    prompt: partial?.prompt ?? '当时具体的取舍标准是什么？有没有差点放弃的瞬间？',
    tone: partial?.tone || 'deepen',
  };
}

export function createEmptyInterviewMapNode(
  partial?: Partial<InterviewMapNode>
): InterviewMapNode {
  return {
    id: partial?.id || `node_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: partial?.title ?? '新采访节点',
    goal: partial?.goal ?? '',
    keyQuestion: partial?.keyQuestion ?? '',
    branches: Array.isArray(partial?.branches) ? partial.branches : [],
  };
}

export function createEmptyInterviewMapTrack(
  partial?: Partial<InterviewMapTrack>,
  trackIndex = 0
): InterviewMapTrack {
  return {
    id: partial?.id || `track_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: partial?.name ?? `主线 ${trackIndex + 1}`,
    summary: partial?.summary ?? '',
    color:
      partial?.color ||
      INTERVIEW_MAP_TRACK_COLORS[trackIndex % INTERVIEW_MAP_TRACK_COLORS.length],
    nodes: Array.isArray(partial?.nodes) ? partial.nodes : [],
  };
}

export function createEmptyPlanningState(): PlanningStudioState {
  return {
    rssUrl: '',
    show: null,
    pastEpisodes: [],
    shows: [],
    activeShowId: null,
    people: [],
    plans: [],
    activePlanId: null,
  };
}

export function showProfileToRssShowInfo(profile: ShowProfile): RssShowInfo {
  return {
    rssUrl: profile.rssUrl || '',
    title: profile.title,
    description: profile.description,
    author: profile.author || '',
    imageUrl: profile.coverUrl,
    link: profile.link,
    language: profile.language,
    fetchedAt: profile.fetchedAt || profile.updatedAt,
  };
}

function normalizeShowProfile(raw: Partial<ShowProfile> & { id?: string }): ShowProfile {
  const now = new Date().toISOString();
  const rssUrl = typeof raw.rssUrl === 'string' ? raw.rssUrl.trim() : '';
  const rawTemplates = Array.isArray(raw.episodeTitleTemplates)
    ? raw.episodeTitleTemplates
        .filter((item): item is EpisodeTitleTemplateItem =>
          Boolean(item && typeof item === 'object' && typeof item.template === 'string')
        )
        .map((item, idx) => ({
          id:
            typeof item.id === 'string' && item.id.trim()
              ? item.id.trim()
              : `tpl_${idx}_${Date.now()}`,
          name: typeof item.name === 'string' ? item.name : `系列 ${idx + 1}`,
          template: item.template,
        }))
    : undefined;
  const legacyTemplate =
    typeof raw.episodeTitleTemplate === 'string' ? raw.episodeTitleTemplate : undefined;

  return {
    id: raw.id || `show_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : '未命名播客节目',
    subtitle: typeof raw.subtitle === 'string' ? raw.subtitle.trim() : undefined,
    description: typeof raw.description === 'string' ? raw.description : '',
    author: typeof raw.author === 'string' ? raw.author : '',
    coverUrl: typeof raw.coverUrl === 'string' ? raw.coverUrl : undefined,
    rssUrl: rssUrl || undefined,
    source: raw.source === 'rss' || (!raw.source && Boolean(rssUrl)) ? 'rss' : 'scratch',
    hostIds: Array.isArray(raw.hostIds) ? raw.hostIds : [],
    pastEpisodes: Array.isArray(raw.pastEpisodes) ? raw.pastEpisodes : [],
    link: typeof raw.link === 'string' ? raw.link : undefined,
    language: typeof raw.language === 'string' ? raw.language : undefined,
    ...(legacyTemplate !== undefined ? { episodeTitleTemplate: legacyTemplate } : {}),
    ...(rawTemplates !== undefined ? { episodeTitleTemplates: rawTemplates } : {}),
    fetchedAt: typeof raw.fetchedAt === 'string' ? raw.fetchedAt : undefined,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
  };
}

export function syncActiveShowFields(state: PlanningStudioState): PlanningStudioState {
  const shows = Array.isArray(state.shows) ? state.shows : [];
  if (shows.length === 0) {
    return {
      ...state,
      shows: [],
      activeShowId: null,
      rssUrl: '',
      show: null,
      pastEpisodes: [],
    };
  }

  const matched =
    state.activeShowId === null
      ? null
      : shows.find((s) => s.id === state.activeShowId) || shows[0];

  if (!matched) {
    return {
      ...state,
      shows,
      activeShowId: null,
      rssUrl: '',
      show: null,
      pastEpisodes: [],
    };
  }

  const showPlans = getPlansForShow({ ...state, shows, activeShowId: matched.id }, matched.id);
  const currentActivePlanValid =
    state.activePlanId !== null && showPlans.some((p) => p.id === state.activePlanId);

  return {
    ...state,
    shows,
    activeShowId: matched.id,
    rssUrl: matched.rssUrl || '',
    show: showProfileToRssShowInfo(matched),
    pastEpisodes: matched.pastEpisodes,
    activePlanId: currentActivePlanValid ? state.activePlanId : showPlans[0]?.id ?? null,
  };
}

function normalizeRssUrlForDedupe(url?: string): string {
  return (url || '').trim().replace(/\/+$/, '').toLowerCase();
}

function getShowDedupeKey(show: ShowProfile): string {
  const normRss = normalizeRssUrlForDedupe(show.rssUrl);
  if (normRss) return `rss:${normRss}`;
  const normTitle = (show.title || '').trim().toLowerCase();
  if (normTitle) return `${show.source || 'scratch'}:${normTitle}`;
  return `id:${show.id}`;
}

export function dedupeShowsInState(
  shows: ShowProfile[],
  plans: EpisodePlan[],
  activeShowId?: string | null
): {
  shows: ShowProfile[];
  plans: EpisodePlan[];
  activeShowId: string | null | undefined;
} {
  if (shows.length <= 1) {
    return { shows, plans, activeShowId };
  }
  const keyToKeptShow = new Map<string, ShowProfile>();
  const idAliasMap = new Map<string, string>();
  const orderedKeys: string[] = [];

  for (const show of shows) {
    const key = getShowDedupeKey(show);
    const existing = keyToKeptShow.get(key);
    if (!existing) {
      keyToKeptShow.set(key, show);
      orderedKeys.push(key);
      continue;
    }
    // 保留更新时间更晚或往期单集更丰富的那条，并记录 id 映射以迁移关联规划
    const existingScore = (existing.pastEpisodes?.length || 0) * 1000;
    const incomingScore = (show.pastEpisodes?.length || 0) * 1000;
    const existingTime = existing.updatedAt || existing.createdAt || '';
    const incomingTime = show.updatedAt || show.createdAt || '';
    const keepIncoming =
      incomingScore !== existingScore
        ? incomingScore > existingScore
        : incomingTime.localeCompare(existingTime) > 0;

    if (keepIncoming) {
      const merged: ShowProfile = {
        ...show,
        hostIds: Array.from(new Set([...(existing.hostIds || []), ...(show.hostIds || [])])),
      };
      keyToKeptShow.set(key, merged);
      idAliasMap.set(existing.id, merged.id);
    } else {
      const merged: ShowProfile = {
        ...existing,
        hostIds: Array.from(new Set([...(existing.hostIds || []), ...(show.hostIds || [])])),
      };
      keyToKeptShow.set(key, merged);
      idAliasMap.set(show.id, merged.id);
    }
  }

  if (idAliasMap.size === 0) {
    return { shows, plans, activeShowId };
  }

  const resolveShowId = (id: string): string => {
    let cur = id;
    const seen = new Set<string>();
    while (idAliasMap.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = idAliasMap.get(cur)!;
    }
    return cur;
  };

  const dedupedShows = orderedKeys.map((k) => keyToKeptShow.get(k)!);
  const dedupedPlans = plans.map((p) =>
    p.showId ? { ...p, showId: resolveShowId(p.showId) } : p
  );
  const nextActiveShowId =
    typeof activeShowId === 'string' ? resolveShowId(activeShowId) : activeShowId;

  return {
    shows: dedupedShows,
    plans: dedupedPlans,
    activeShowId: nextActiveShowId,
  };
}

export function migratePlanningStudioState(
  parsed: Partial<PlanningStudioState>
): PlanningStudioState {
  const people = Array.isArray(parsed.people) ? parsed.people : [];
  const rawPlans = Array.isArray(parsed.plans) ? parsed.plans : [];
  const legacyEpisodes = Array.isArray(parsed.pastEpisodes) ? parsed.pastEpisodes : [];
  const legacyRssUrl = typeof parsed.rssUrl === 'string' ? parsed.rssUrl.trim() : '';
  const legacyShow = parsed.show ?? null;

  let shows: ShowProfile[] = Array.isArray(parsed.shows)
    ? parsed.shows.map((s) => normalizeShowProfile(s))
    : [];
  let activeShowId: string | null | undefined =
    parsed.activeShowId === null
      ? null
      : typeof parsed.activeShowId === 'string'
      ? parsed.activeShowId
      : undefined;
  let plans = rawPlans;

  // Backward compatibility: migrate legacy single-show state (show / rssUrl / pastEpisodes)
  if (shows.length === 0 && (legacyShow || legacyEpisodes.length > 0 || legacyRssUrl)) {
    const now = new Date().toISOString();
    const effectiveRss = legacyRssUrl || legacyShow?.rssUrl || '';
    const migratedShow: ShowProfile = {
      id: 'show_migrated_default',
      title: legacyShow?.title?.trim() || '我的播客节目',
      description: legacyShow?.description || '',
      author: legacyShow?.author || '',
      coverUrl: legacyShow?.imageUrl,
      rssUrl: effectiveRss || undefined,
      source: effectiveRss ? 'rss' : 'scratch',
      hostIds: [],
      pastEpisodes: legacyEpisodes,
      link: legacyShow?.link,
      language: legacyShow?.language,
      fetchedAt: legacyShow?.fetchedAt,
      createdAt: legacyShow?.fetchedAt || now,
      updatedAt: now,
    };
    shows = [migratedShow];
    activeShowId = migratedShow.id;
    plans = rawPlans.map((p) => (p.showId ? p : { ...p, showId: migratedShow.id }));
  }

  const deduped = dedupeShowsInState(shows, plans, activeShowId);

  return syncActiveShowFields({
    rssUrl: legacyRssUrl,
    show: legacyShow,
    pastEpisodes: legacyEpisodes,
    shows: deduped.shows,
    activeShowId: deduped.activeShowId,
    people,
    plans: deduped.plans,
    activePlanId: typeof parsed.activePlanId === 'string' ? parsed.activePlanId : null,
    ...(typeof parsed.updatedAt === 'string' && parsed.updatedAt ? { updatedAt: parsed.updatedAt } : {}),
  });
}

export function getPlanningStudioLatestTimestamp(
  st: PlanningStudioState,
  serverUpdatedAt?: string | null
): string {
  const times: string[] = [];
  if (typeof serverUpdatedAt === 'string' && serverUpdatedAt.trim()) {
    times.push(serverUpdatedAt.trim());
  }
  if (typeof st.updatedAt === 'string' && st.updatedAt.trim()) {
    times.push(st.updatedAt.trim());
  }
  for (const s of st.shows || []) {
    if (s.updatedAt) times.push(s.updatedAt);
  }
  for (const p of st.plans || []) {
    if (p.updatedAt) times.push(p.updatedAt);
    if (p.lastOperation?.at) times.push(p.lastOperation.at);
  }
  for (const person of st.people || []) {
    if (person.updatedAt) times.push(person.updatedAt);
  }
  if (times.length === 0) return '';
  times.sort();
  return times[times.length - 1] || '';
}

export function loadPlanningStudioState(): PlanningStudioState {
  try {
    const raw = window.localStorage.getItem(PLANNING_STUDIO_STORAGE_KEY);
    if (!raw) return createEmptyPlanningState();
    const parsed = JSON.parse(raw) as Partial<PlanningStudioState>;
    return migratePlanningStudioState(parsed);
  } catch {
    return createEmptyPlanningState();
  }
}

export function savePlanningStudioState(state: PlanningStudioState): void {
  try {
    window.localStorage.setItem(PLANNING_STUDIO_STORAGE_KEY, JSON.stringify(state));
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('podcraft:planning-studio-updated'));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function createShowFromScratch(params: {
  title: string;
  subtitle?: string;
  description?: string;
  hostIds?: string[];
}): ShowProfile {
  const now = new Date().toISOString();
  const id = `show_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  return {
    id,
    title: params.title.trim() || '未命名播客节目',
    subtitle: params.subtitle?.trim() || undefined,
    description: params.description?.trim() || '',
    source: 'scratch',
    hostIds: Array.isArray(params.hostIds) ? [...params.hostIds] : [],
    pastEpisodes: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function createShowFromRss(params: {
  rssUrl: string;
  title: string;
  description?: string;
  author?: string;
  coverUrl?: string;
  link?: string;
  language?: string;
  fetchedAt?: string;
  episodes: RssEpisodeItem[];
}): ShowProfile {
  const now = new Date().toISOString();
  const id = `show_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  return {
    id,
    title: params.title.trim() || '未命名 RSS 节目',
    description: params.description?.trim() || '',
    author: params.author?.trim() || '',
    coverUrl: params.coverUrl?.trim() || undefined,
    rssUrl: params.rssUrl.trim(),
    source: 'rss',
    hostIds: [],
    pastEpisodes: [...params.episodes],
    link: params.link,
    language: params.language,
    fetchedAt: params.fetchedAt || now,
    createdAt: now,
    updatedAt: now,
  };
}

export function addScratchShowToState(
  state: PlanningStudioState,
  params: {
    title: string;
    subtitle?: string;
    description?: string;
    hostIds?: string[];
  }
): PlanningStudioState {
  const newShow = createShowFromScratch(params);
  const shows = [...(state.shows ?? []), newShow];
  return syncActiveShowFields({
    ...state,
    shows,
    activeShowId: newShow.id,
  });
}

export function addRssShowToState(
  state: PlanningStudioState,
  params: {
    rssUrl: string;
    title: string;
    description?: string;
    author?: string;
    coverUrl?: string;
    link?: string;
    language?: string;
    fetchedAt?: string;
    episodes: RssEpisodeItem[];
  }
): PlanningStudioState {
  const normIncomingRss = normalizeRssUrlForDedupe(params.rssUrl);
  const existingShows = state.shows ?? [];
  const existingMatch = existingShows.find(
    (s) => normIncomingRss && normalizeRssUrlForDedupe(s.rssUrl) === normIncomingRss
  );
  if (existingMatch) {
    const now = new Date().toISOString();
    const updatedShow: ShowProfile = {
      ...existingMatch,
      title: params.title.trim() || existingMatch.title,
      description: params.description ?? existingMatch.description,
      author: params.author ?? existingMatch.author,
      coverUrl: params.coverUrl ?? existingMatch.coverUrl,
      link: params.link ?? existingMatch.link,
      language: params.language ?? existingMatch.language,
      fetchedAt: params.fetchedAt || now,
      pastEpisodes: params.episodes,
      updatedAt: now,
    };
    const shows = existingShows.map((s) => (s.id === existingMatch.id ? updatedShow : s));
    return syncActiveShowFields({
      ...state,
      shows,
      activeShowId: existingMatch.id,
    });
  }
  const newShow = createShowFromRss(params);
  const shows = [...existingShows, newShow];
  return syncActiveShowFields({
    ...state,
    shows,
    activeShowId: newShow.id,
  });
}

export function selectActiveShow(
  state: PlanningStudioState,
  showId: string | null
): PlanningStudioState {
  const shows = state.shows ?? [];
  if (showId === null) {
    return syncActiveShowFields({
      ...state,
      shows,
      activeShowId: null,
    });
  }
  if (!shows.some((s) => s.id === showId)) {
    return state;
  }
  return syncActiveShowFields({
    ...state,
    shows,
    activeShowId: showId,
  });
}

export function deleteShowFromState(
  state: PlanningStudioState,
  showId: string
): PlanningStudioState {
  const shows = (state.shows ?? []).filter((s) => s.id !== showId);
  const plans = state.plans.filter((p) => p.showId !== showId);
  const nextActiveShowId =
    state.activeShowId === showId ? shows[0]?.id ?? null : state.activeShowId ?? null;
  return syncActiveShowFields({
    ...state,
    shows,
    plans,
    activeShowId: nextActiveShowId,
  });
}

export function updateShowInState(
  state: PlanningStudioState,
  showId: string,
  patch:
    | Partial<Omit<ShowProfile, 'id' | 'createdAt'>>
    | ((prev: ShowProfile) => Partial<Omit<ShowProfile, 'id' | 'createdAt'>>)
): PlanningStudioState {
  const now = new Date().toISOString();
  const shows = (state.shows ?? []).map((s) => {
    if (s.id !== showId) return s;
    const resolvedPatch = typeof patch === 'function' ? patch(s) : patch;
    return {
      ...s,
      ...resolvedPatch,
      updatedAt: now,
    };
  });
  return syncActiveShowFields({
    ...state,
    shows,
  });
}

export function getActiveShow(state: PlanningStudioState): ShowProfile | null {
  const shows = state.shows ?? [];
  if (!state.activeShowId) return null;
  return shows.find((s) => s.id === state.activeShowId) ?? null;
}

export function getPlansForShow(
  state: PlanningStudioState,
  showId?: string | null
): EpisodePlan[] {
  const targetId = showId === undefined ? state.activeShowId : showId;
  if (!targetId) {
    const shows = state.shows ?? [];
    return shows.length === 0 ? state.plans : [];
  }
  return state.plans.filter((p) => p.showId === targetId);
}

export function addPlanToState(
  state: PlanningStudioState,
  partial?: Partial<EpisodePlan>
): PlanningStudioState {
  const now = new Date().toISOString();
  const newPlan = createEmptyEpisodePlan({
    ...partial,
    showId: partial?.showId ?? state.activeShowId ?? undefined,
    lastOperation: partial?.lastOperation ?? {
      stage: 'outline',
      label: '新建规划',
      at: now,
    },
  });
  return {
    ...state,
    plans: [newPlan, ...state.plans],
    activePlanId: newPlan.id,
    updatedAt: now,
  };
}

export const NO_TITLE_TEMPLATE_ID = '__none__';

export const EPISODE_TITLE_TEMPLATE_PRESETS: Array<{
  name: string;
  label: string;
  template: string;
}> = [
  { name: '正片 EP', label: 'EP01 | 标题', template: 'EP{num:02} | {title}' },
  { name: '特别篇 SP', label: 'SP01 | 标题', template: 'SP{num:02} | {title}' },
  { name: '特别专题', label: '特别专题01 · 标题', template: '特别专题{num:02} · {title}' },
  { name: 'Vol. 系列', label: 'Vol.1 标题', template: 'Vol.{num} {title}' },
  { name: '第X期', label: '第1期：标题', template: '第{num}期：{title}' },
  { name: '#序号', label: '#1 标题', template: '#{num} {title}' },
];

export function getShowTitleTemplates(
  show?: Pick<ShowProfile, 'episodeTitleTemplate' | 'episodeTitleTemplates'> | null
): EpisodeTitleTemplateItem[] {
  if (!show) return [];
  if (Array.isArray(show.episodeTitleTemplates)) {
    return show.episodeTitleTemplates;
  }
  const legacy = show.episodeTitleTemplate?.trim();
  if (legacy) {
    return [{ id: 'tpl_default', name: '默认系列', template: legacy }];
  }
  return [];
}

export function getPlanEffectiveTemplate(
  plan?: Pick<EpisodePlan, 'titleTemplateId'> | null,
  show?: Pick<ShowProfile, 'episodeTitleTemplate' | 'episodeTitleTemplates'> | null
): EpisodeTitleTemplateItem | null {
  const templates = getShowTitleTemplates(show);
  if (templates.length === 0) return null;
  if (plan?.titleTemplateId === NO_TITLE_TEMPLATE_ID) return null;
  if (plan?.titleTemplateId) {
    const matched = templates.find((t) => t.id === plan.titleTemplateId);
    if (matched) return matched;
  }
  return templates[0] ?? null;
}

export const ALL_TITLE_TEMPLATE_FILTER_ID = 'all';

export function filterPlansByTitleTemplate<T extends Pick<EpisodePlan, 'titleTemplateId'>>(
  plans: T[],
  filterId: string,
  show?: Pick<ShowProfile, 'episodeTitleTemplate' | 'episodeTitleTemplates'> | null
): T[] {
  if (!filterId || filterId === ALL_TITLE_TEMPLATE_FILTER_ID) {
    return plans;
  }
  if (filterId === NO_TITLE_TEMPLATE_ID) {
    return plans.filter((pl) => getPlanEffectiveTemplate(pl, show) === null);
  }
  return plans.filter((pl) => getPlanEffectiveTemplate(pl, show)?.id === filterId);
}

export function countPlansByTitleTemplate(
  plans: Array<Pick<EpisodePlan, 'titleTemplateId'>>,
  show?: Pick<ShowProfile, 'episodeTitleTemplate' | 'episodeTitleTemplates'> | null
): { byTemplateId: Record<string, number>; unassigned: number } {
  const byTemplateId: Record<string, number> = {};
  let unassigned = 0;
  for (const pl of plans) {
    const tpl = getPlanEffectiveTemplate(pl, show);
    if (!tpl) {
      unassigned += 1;
    } else {
      byTemplateId[tpl.id] = (byTemplateId[tpl.id] || 0) + 1;
    }
  }
  return { byTemplateId, unassigned };
}

function escapeRegExpForTemplate(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractNumberByTemplate(epTitle: string, templateStr: string): number | null {
  const tpl = templateStr.trim();
  if (!tpl) return null;
  const numTokenMatch = tpl.match(/\{num(?::0*\d+)?\}/i);
  if (!numTokenMatch || numTokenMatch.index === undefined) return null;

  const beforeToken = tpl
    .slice(0, numTokenMatch.index)
    .replace(/\{show\}/gi, '')
    .trim();
  const afterToken = tpl
    .slice(numTokenMatch.index + numTokenMatch[0].length)
    .replace(/\{title\}.*$/i, '')
    .replace(/\{show\}/gi, '')
    .trim();

  if (beforeToken) {
    const prefixPattern = escapeRegExpForTemplate(beforeToken).replace(/\s+/g, '\\s*');
    const suffixPattern = afterToken
      ? `(?:\\s*${escapeRegExpForTemplate(afterToken)})?`
      : '';
    const regex = new RegExp(`${prefixPattern}\\s*0*(\\d{1,5})${suffixPattern}`, 'i');
    const m = epTitle.match(regex);
    if (m?.[1]) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

export function inferNextEpisodeNumber(
  pastEpisodes: RssEpisodeItem[] = [],
  plans: EpisodePlan[] = [],
  targetTemplate?: EpisodeTitleTemplateItem | null
): number {
  let maxNum = 0;

  if (targetTemplate) {
    for (const p of plans) {
      if (p.titleTemplateId !== targetTemplate.id) continue;
      if (
        typeof p.episodeNumber === 'number' &&
        Number.isFinite(p.episodeNumber) &&
        p.episodeNumber > maxNum
      ) {
        maxNum = Math.floor(p.episodeNumber);
      }
    }
    for (const ep of pastEpisodes) {
      const matched = extractNumberByTemplate(ep.title || '', targetTemplate.template);
      if (matched !== null && matched > maxNum) {
        maxNum = matched;
      }
    }
    return maxNum + 1;
  }

  for (const p of plans) {
    if (
      typeof p.episodeNumber === 'number' &&
      Number.isFinite(p.episodeNumber) &&
      p.episodeNumber > maxNum
    ) {
      maxNum = Math.floor(p.episodeNumber);
    }
  }
  const epRegex =
    /(?:^|[\s\[\(【（|·\-_])(?:EP|Ep|ep|Vol\.?|VOL\.?|#)\s*0*(\d{1,5})(?:\b|[\s\]\)】）|:：·\-_])|第\s*0*(\d{1,5})\s*[期集]/;
  for (const ep of pastEpisodes) {
    const m = (ep.title || '').match(epRegex);
    const raw = m?.[1] || m?.[2];
    if (raw) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }
  return maxNum + 1;
}

export function formatEpisodeTitleWithTemplate(
  template: string,
  params: {
    num?: number | null;
    title?: string;
    showTitle?: string;
  }
): string {
  const tpl = (template || '').trim();
  const baseTitle = (params.title || '').trim();
  const showTitle = (params.showTitle || '').trim();
  if (!tpl) return baseTitle;

  const hasValidNum =
    typeof params.num === 'number' && Number.isFinite(params.num) && params.num >= 0;

  let result = tpl;
  if (hasValidNum) {
    const intNum = Math.floor(params.num as number);
    result = result.replace(/\{num(?::0*(\d+))?\}/gi, (_match, padRaw) => {
      const pad = padRaw ? Math.min(8, Math.max(1, Number.parseInt(padRaw, 10))) : 0;
      const str = String(intNum);
      return pad > 0 ? str.padStart(pad, '0') : str;
    });
  } else {
    // 若未填序号，移除序号占位符及其常见紧邻前缀/分隔符
    result = result.replace(/(?:EP|Vol\.?|第|#)?\s*\{num(?::0*\d+)?\}\s*(?:期|集)?\s*[\|·:：\-\s]*/gi, '');
  }

  result = result.replace(/\{show\}/gi, showTitle);
  result = result.replace(/\{title\}/gi, baseTitle);
  // 清理因缺省标题或节目名产生的首尾冗余分隔符
  result = result
    .replace(/^[\s|·:：\-]+/, '')
    .replace(/[\s|·:：\-]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return result || baseTitle;
}

export function getPlanFormattedTitle(
  plan: Pick<EpisodePlan, 'title' | 'selectedTopicTitle' | 'episodeNumber' | 'titleTemplateId'>,
  show?: Pick<ShowProfile, 'title' | 'episodeTitleTemplate' | 'episodeTitleTemplates'> | null,
  fallback = '未命名规划'
): string {
  const baseTitle = (plan.selectedTopicTitle || '').trim() || (plan.title || '').trim();
  const effectiveTpl = getPlanEffectiveTemplate(plan, show);
  if (
    effectiveTpl?.template?.trim() &&
    typeof plan.episodeNumber === 'number' &&
    Number.isFinite(plan.episodeNumber)
  ) {
    const formatted = formatEpisodeTitleWithTemplate(effectiveTpl.template, {
      num: plan.episodeNumber,
      title: baseTitle || fallback,
      showTitle: show?.title,
    });
    if (formatted) return formatted;
  }
  return baseTitle || fallback;
}

export function reorderShowPlansInState(
  state: PlanningStudioState,
  showId: string,
  orderedPlanIds: string[]
): PlanningStudioState {
  const orderMap = new Map<string, number>();
  orderedPlanIds.forEach((id, idx) => orderMap.set(id, idx));

  const targetPlans = state.plans
    .filter((p) => (p.showId ? p.showId === showId : true))
    .slice()
    .sort((a, b) => {
      const ia = orderMap.has(a.id) ? orderMap.get(a.id)! : Number.MAX_SAFE_INTEGER;
      const ib = orderMap.has(b.id) ? orderMap.get(b.id)! : Number.MAX_SAFE_INTEGER;
      return ia - ib;
    });

  let targetIdx = 0;
  const nextPlans = state.plans.map((p) => {
    const belongsToShow = p.showId ? p.showId === showId : true;
    if (!belongsToShow) return p;
    return targetPlans[targetIdx++] ?? p;
  });

  return {
    ...state,
    plans: nextPlans,
  };
}

export function createPersonProfile(
  partial: Partial<PersonProfile> & { name: string; role: PersonRole }
): PersonProfile {
  const now = new Date().toISOString();
  const id = partial.id || `person_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const colorIdx = Math.abs(id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0)) % PERSON_AVATAR_COLORS.length;
  return {
    id,
    name: partial.name.trim(),
    nickname: partial.nickname?.trim() || '',
    role: partial.role,
    title: partial.title?.trim() || '',
    organization: partial.organization?.trim() || '',
    bio: partial.bio?.trim() || '',
    avatarUrl: partial.avatarUrl?.trim() || '',
    posterUrl: partial.posterUrl?.trim() || '',
    expertiseTags: Array.isArray(partial.expertiseTags) ? partial.expertiseTags : [],
    notableWorks: partial.notableWorks?.trim() || '',
    socialAccounts: Array.isArray(partial.socialAccounts) ? partial.socialAccounts : [],
    contact: partial.contact?.trim() || '',
    notes: partial.notes?.trim() || '',
    avatarColor: partial.avatarColor || PERSON_AVATAR_COLORS[colorIdx],
    createdAt: partial.createdAt || now,
    updatedAt: now,
  };
}

/**
 * 将人物库档案转换为 Shownotes 嘉宾条目：
 * - 若填写了昵称，则优先在 Shownotes 中显示昵称；
 * - 携带个人海报图片（若有）与多个社交媒体账号/链接；
 * - 绝对不将内部「采访备注 (notes)」同步到 Shownotes。
 */
export function personProfileToShownotesGuest(
  person: PersonProfile,
  idx: number
): ShownotesGuest {
  const displayName = person.nickname?.trim() || person.name;
  const cleanedSocials = (person.socialAccounts || [])
    .map((s) => ({
      platform: s.platform?.trim() || '',
      handle: s.handle?.trim() || '',
      ...(s.url?.trim() ? { url: s.url.trim() } : {}),
    }))
    .filter((s) => s.platform || s.handle || s.url);

  const cleanedTags = (person.expertiseTags || []).map((t) => t.trim()).filter(Boolean);
  const wechatFromSocial = cleanedSocials.find((s) =>
    /^(微信|wechat|wx)$/i.test(s.platform)
  );
  const resolvedContact =
    person.contact?.trim() || wechatFromSocial?.handle || wechatFromSocial?.url || '';

  return {
    id: `plan_person_${person.id}`,
    name: displayName,
    roleLabel:
      person.role === 'host' || person.role === 'co_host'
        ? '主播'
        : '嘉宾',
    roleTitle: person.title?.trim() || '',
    company: person.organization?.trim() || '',
    bio: person.bio?.trim() || '',
    contact: resolvedContact,
    socialAccount: cleanedSocials[0]?.handle || cleanedSocials[0]?.url || '',
    socialAccounts: cleanedSocials,
    ...(cleanedTags.length > 0 ? { tags: cleanedTags } : {}),
    avatarStyle: 'mic',
    avatarBgColor: person.avatarColor || '#3b82f6',
    avatarSeed: `${displayName}_${idx}`,
    ...(person.posterUrl?.trim()
      ? { customAvatarUrl: person.posterUrl.trim() }
      : {}),
  };
}

export function createEmptyEpisodePlan(partial?: Partial<EpisodePlan>): EpisodePlan {
  const now = new Date().toISOString();
  return {
    id: partial?.id || `plan_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    showId: partial?.showId,
    titleTemplateId: partial?.titleTemplateId ?? null,
    seasonNumber:
      typeof partial?.seasonNumber === 'number' && Number.isFinite(partial.seasonNumber)
        ? Math.floor(partial.seasonNumber)
        : null,
    episodeNumber:
      typeof partial?.episodeNumber === 'number' && Number.isFinite(partial.episodeNumber)
        ? Math.floor(partial.episodeNumber)
        : null,
    title: partial?.title?.trim() || '',
    status: partial?.status || 'draft',
    hostIds: partial?.hostIds || [],
    guestIds: partial?.guestIds || [],
    guestBackground: partial?.guestBackground || '',
    initialIdea: partial?.initialIdea || '',
    targetAudience: partial?.targetAudience || '',
    estimatedDurationMin: partial?.estimatedDurationMin ?? 60,
    plannedRecordDate: partial?.plannedRecordDate || '',
    plannedPublishDate: partial?.plannedPublishDate || '',
    linkedRecordingDir: partial?.linkedRecordingDir || '',
    linkedRecordingFiles: partial?.linkedRecordingFiles ? [...partial.linkedRecordingFiles] : [],
    linkedProjectPath: partial?.linkedProjectPath || '',
    linkedProjectTitle: partial?.linkedProjectTitle || '',
    lifecycleDates: partial?.lifecycleDates ? { ...partial.lifecycleDates } : {},
    lifecycleNotes: partial?.lifecycleNotes ? { ...partial.lifecycleNotes } : {},
    selectedTopicTitle: partial?.selectedTopicTitle || '',
    topicSuggestions: partial?.topicSuggestions || [],
    questions: partial?.questions || [],
    interviewMap: partial?.interviewMap || { tracks: [], notes: '' },
    tips: partial?.tips || {
      guestHighlights: [],
      pastEpisodeOverlapNotes: '',
      pacingTips: [],
      sensitiveAvoidances: [],
      breakthroughTechniques: [],
      hostDivisionTips: [],
    },
    materials: partial?.materials || [],
    guestNotes: partial?.guestNotes || '',
    shareRecord: partial?.shareRecord,
    ...(partial?.lastOperation ? { lastOperation: partial.lastOperation } : {}),
    createdAt: partial?.createdAt || now,
    updatedAt: now,
  };
}

export function importPeopleFromTracks(
  existing: PersonProfile[],
  tracks: SpeakerTrack[]
): PersonProfile[] {
  const next = [...existing];
  const existingNames = new Set(existing.map((p) => p.name.trim().toLowerCase()));
  for (const track of tracks) {
    if (track.role === 'bgm' || track.role === 'ref') continue;
    const cleanName = track.name.trim();
    if (!cleanName || existingNames.has(cleanName.toLowerCase())) continue;
    const role: PersonRole =
      track.role === 'host' ? 'host' : track.role === 'co_host' ? 'co_host' : 'guest';
    next.push(
      createPersonProfile({
        name: cleanName,
        role,
        avatarColor: track.color || undefined,
        notes: '从当前音轨列表导入',
      })
    );
    existingNames.add(cleanName.toLowerCase());
  }
  return next;
}

export function findOverlappingPastEpisodes(
  keywords: string[],
  pastEpisodes: RssEpisodeItem[]
): RssEpisodeItem[] {
  const cleanKw = keywords
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k.length >= 2);
  if (cleanKw.length === 0 || pastEpisodes.length === 0) return [];
  const scored: Array<{ ep: RssEpisodeItem; hits: number }> = [];
  for (const ep of pastEpisodes) {
    const hay = `${ep.title} ${ep.summary.slice(0, 300)}`.toLowerCase();
    let hits = 0;
    for (const kw of cleanKw) {
      if (hay.includes(kw)) hits += 1;
    }
    if (hits > 0) scored.push({ ep, hits });
  }
  return scored
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 5)
    .map((x) => x.ep);
}

/**
 * 根据嘉宾背景、初步想法与问题列表，生成多主线 + 可能支线的采访地图。
 */
export function buildLocalInterviewMap(params: {
  plan: EpisodePlan;
  hosts: PersonProfile[];
  guests: PersonProfile[];
  questions?: PlanQuestionItem[];
  topicSuggestions?: PlanTopicSuggestion[];
}): InterviewMapData {
  const { plan, guests, questions = plan.questions, topicSuggestions = plan.topicSuggestions } = params;
  const primaryGuest = guests[0];
  const guestName = primaryGuest?.name || '嘉宾';
  const guestDomain =
    primaryGuest?.expertiseTags.slice(0, 2).join('与') ||
    primaryGuest?.organization ||
    plan.initialIdea.trim().slice(0, 18) ||
    '一线实战';
  const baseSeed = plan.initialIdea.trim() || `${guestName}的${guestDomain}实践`;
  const nowId = Date.now();

  const warmupQ = questions.find((q) => q.stage === 'warmup')?.question;
  const coreQs = questions.filter((q) => q.stage === 'core');
  const counterQ = questions.find((q) => q.stage === 'counterpoint')?.question;
  const closingQ = questions.find((q) => q.stage === 'closing')?.question;
  const firstAngle = topicSuggestions[0]?.angle;

  const tracks: InterviewMapTrack[] = [
    {
      id: `track_${nowId}_1`,
      name: '主线一：破冰与个人转折',
      summary: `快速建立信任，从 ${guestName} 的真实近况与关键转折切入`,
      color: INTERVIEW_MAP_TRACK_COLORS[0],
      nodes: [
        {
          id: `node_${nowId}_1_1`,
          title: '现状切片与破冰',
          goal: '避开官宣履历，用具体在做的事打开话匣子',
          keyQuestion:
            warmupQ ||
            `如果不用头衔介绍自己，你最近半年花最多时间折腾的一件事是什么？`,
          branches: [
            {
              id: `br_${nowId}_1_1a`,
              label: '嘉宾聊到跨界/意外选择',
              prompt: '当时周围人的反应是什么？是什么让你决定不顾阻力也要试一试？',
              tone: 'story',
            },
            {
              id: `br_${nowId}_1_1b`,
              label: '嘉宾回答偏官方或简短',
              prompt: '能把这件事拆解到最近一周某天下午的一个具体工作瞬间吗？',
              tone: 'deepen',
            },
          ],
        },
        {
          id: `node_${nowId}_1_2`,
          title: '切入「初步想法」的起点',
          goal: firstAngle || `自然过渡到本期核心主题「${baseSeed}」`,
          keyQuestion:
            coreQs[0]?.question ||
            `回到「${baseSeed}」，最初是哪个具体信号让你意识到这件事非做不可？`,
          branches: [
            {
              id: `br_${nowId}_1_2a`,
              label: '提及某个关键人物或贵人',
              prompt: '对方当时说了哪句话或做了什么决定，直接改变了你的判断？',
              tone: 'story',
            },
          ],
        },
      ],
    },
    {
      id: `track_${nowId}_2`,
      name: '主线二：一线实战与踩坑复盘',
      summary: '聚焦真实决策现场、代价与可复用方法论',
      color: INTERVIEW_MAP_TRACK_COLORS[1],
      nodes: [
        {
          id: `node_${nowId}_2_1`,
          title: '最贵的一次“学费”',
          goal: '获取真实脆弱面与一线避坑细节',
          keyQuestion:
            coreQs[1]?.question ||
            `在推进「${baseSeed}」时，哪一次误判或踩坑代价最大？当时怎么扛过来的？`,
          branches: [
            {
              id: `br_${nowId}_2_1a`,
              label: '涉及团队或合作分歧',
              prompt: '复盘来看，当时忽略了什么早期信号？后来建立了什么机制防止再犯？',
              tone: 'deepen',
            },
            {
              id: `br_${nowId}_2_1b`,
              label: '如果嘉宾轻描淡写带过',
              prompt: '当时最坏的局面是什么？有没有哪一刻真的想过要停掉？',
              tone: 'pivot',
            },
          ],
        },
        {
          id: `node_${nowId}_2_2`,
          title: '日常执行的关键动作',
          goal: '把抽象经验拉回可感知的工作流与判断标准',
          keyQuestion:
            coreQs[2]?.question ||
            `抛开宏大叙事，你在具体执行上每天/每周最盯紧的指标或动作是什么？`,
          branches: [
            {
              id: `br_${nowId}_2_2a`,
              label: '提及具体工具、数据或工作流',
              prompt: '这个做法适合小团队/个人直接照搬吗？边界条件在哪里？',
              tone: 'deepen',
            },
          ],
        },
      ],
    },
    {
      id: `track_${nowId}_3`,
      name: '主线三：反常识碰撞与收尾金句',
      summary: '制造观点张力，沉淀听众可带走的判断与推荐',
      color: INTERVIEW_MAP_TRACK_COLORS[2],
      nodes: [
        {
          id: `node_${nowId}_3_1`,
          title: '行业共识的反面',
          goal: '形成有传播度的观点冲突与思辨',
          keyQuestion:
            counterQ ||
            `在${guestDomain}领域，现在行业很流行一个说法，但你个人其实持保留态度的是什么？`,
          branches: [
            {
              id: `br_${nowId}_3_1a`,
              label: '嘉宾给出锋利或争议观点',
              prompt: '那主流派的逻辑漏洞在哪？你的这套反常识判断在什么前提下会失效？',
              tone: 'counter',
            },
          ],
        },
        {
          id: `node_${nowId}_3_2`,
          title: '给听众的行动锚点与推荐',
          goal: '自然收尾并沉淀 Shownotes 参考资料',
          keyQuestion:
            closingQ ||
            `最后请给听友留一样你近期反复推荐的东西——可以是一本书、一部作品或一句话。`,
          branches: [
            {
              id: `br_${nowId}_3_2a`,
              label: '嘉宾推荐了书/作品/工具',
              prompt: '它最近一次真正帮到你解决具体问题，是在什么场景下？',
              tone: 'story',
            },
          ],
        },
      ],
    },
  ];

  return {
    tracks,
    notes: '录制时可根据嘉宾状态在三条主线间灵活跳转；遇到高能回答优先沿虚线支线深挖 1-2 轮。',
  };
}

/**
 * 本地智能规则引擎：在未配置云端大模型 Key 时，根据嘉宾背景、领域标签、代表作与过往 RSS 单集，
 * 生成差异化选题分析、结构化问题列表与提问建议。
 */
export function buildLocalEpisodePlanAnalysis(params: {
  plan: EpisodePlan;
  hosts: PersonProfile[];
  guests: PersonProfile[];
  pastEpisodes: RssEpisodeItem[];
}): {
  guestHighlights: string[];
  pastEpisodeOverlapNotes: string;
  topicSuggestions: PlanTopicSuggestion[];
  questions: PlanQuestionItem[];
  interviewMap: InterviewMapData;
  tips: PlanInterviewTips;
} {
  const { plan, hosts, guests, pastEpisodes } = params;
  const primaryGuest = guests[0];
  const guestName = primaryGuest?.name || '本期嘉宾';
  const customGuestBg = (plan.guestBackground || '').trim();
  const guestDomain =
    primaryGuest?.expertiseTags.slice(0, 2).join('与') ||
    primaryGuest?.organization ||
    plan.initialIdea.trim().slice(0, 18) ||
    customGuestBg.slice(0, 18) ||
    '一线实战';

  const keywordPool = [
    ...guests.flatMap((g) => g.expertiseTags),
    ...customGuestBg
      .split(/[\s,，。；;、]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2),
    ...plan.initialIdea
      .split(/[\s,，。；;、]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2),
  ];
  const overlapping = findOverlappingPastEpisodes(keywordPool, pastEpisodes);

  const guestHighlights: string[] = [];
  if (customGuestBg) {
    guestHighlights.push(`本期嘉宾背景补充：${customGuestBg.slice(0, 140)}${customGuestBg.length > 140 ? '...' : ''}`);
  }
  for (const g of guests) {
    const roleDesc = [g.title, g.organization].filter(Boolean).join(' · ');
    if (roleDesc) {
      guestHighlights.push(`${g.name}（${roleDesc}）：具备一线决策与实践视角，适合追问真实取舍过程`);
    }
    if (g.expertiseTags.length > 0) {
      guestHighlights.push(`核心擅长领域：${g.expertiseTags.join('、')}`);
    }
    if (g.notableWorks) {
      guestHighlights.push(`代表成果/作品「${g.notableWorks}」可作为具体案例切入点`);
    }
  }
  if (guestHighlights.length === 0) {
    guestHighlights.push('建议先补充嘉宾背景、头衔、代表作或擅长领域标签，以获得更精准的切入点分析。');
  }

  const pastEpisodeOverlapNotes =
    overlapping.length > 0
      ? `检测到过往节目中有 ${overlapping.length} 期涉及相近关键词（如《${overlapping
          .map((e) => e.title)
          .slice(0, 3)
          .join('》《')}》），建议本期避免重复基础概念科普，直接切入「具体案例复盘」与「反常识一线判断」。`
      : pastEpisodes.length > 0
      ? `已比对过往 ${pastEpisodes.length} 期节目，当前方向与过往单集重合度较低，适合作为独立深挖专题。`
      : '尚未加载节目过往 RSS 单集；加载后可自动识别话题重复度并给出避重建议。';

  const baseSeed = plan.initialIdea.trim() || `${guestName}的${guestDomain}实践`;
  const topicSuggestions: PlanTopicSuggestion[] = [
    {
      id: `topic_${Date.now()}_1`,
      title: `从实战一线看「${guestDomain}」：${guestName}踩过的坑与关键转折`,
      angle: `围绕「${baseSeed}」，聚焦具体时间节点上的真实选择与代价`,
      audienceHook: '听众能直接听到可复用的决策框架，而不是空泛的成功学复盘',
      differentiation: '避开宏观趋势空谈，用 2-3 个真实决策现场串起整期叙事',
    },
    {
      id: `topic_${Date.now()}_2`,
      title: `大多数人误解了什么？与 ${guestName} 对谈「${guestDomain}」的反常识`,
      angle: '以行业常见共识与嘉宾真实经验的冲突作为主轴',
      audienceHook: '强观点冲突与真实案例对照，适合切片传播与评论区讨论',
      differentiation: '从争议问题开局，中段用一线数据与细节佐证',
    },
    {
      id: `topic_${Date.now()}_3`,
      title: `普通人/从业者现在还能入局吗？${guestDomain} 的下一个 12 个月`,
      angle: '面向目标听众的行动指南与避坑清单',
      audienceHook: '明确回答听众「听完这期能带走什么判断或方法」',
      differentiation: '结合嘉宾近期观察与听众常见困惑，给出可落地的判断维度',
    },
  ];

  const totalMin = Math.max(20, plan.estimatedDurationMin || 60);
  const warmupMin = Math.max(5, Math.round(totalMin * 0.12));
  const coreMin = Math.max(10, Math.round(totalMin * 0.52));
  const counterMin = Math.max(8, Math.round(totalMin * 0.22));
  const closingMin = Math.max(5, totalMin - warmupMin - coreMin - counterMin);

  const questions: PlanQuestionItem[] = [
    {
      id: `q_${Date.now()}_1`,
      stage: 'warmup',
      question: `如果不用头衔和履历介绍自己，你最近半年花最多时间折腾的一件事是什么？`,
      intent: '打破官宣式自我介绍，快速进入真实工作与生活状态',
      followUps: ['这件事最初是怎么吸引你的？', '最让你意外的一个阻力是什么？'],
      estimatedMin: Math.ceil(warmupMin / 2),
      guestVisible: true,
    },
    {
      id: `q_${Date.now()}_2`,
      stage: 'warmup',
      question: `外界提到${guestDomain}时，最常贴在你或你们团队身上的一个标签是什么？你认同吗？`,
      intent: '建立听众对嘉宾的初始认知，并顺势引出话题主线',
      followUps: ['有没有一个标签是你特别想撕掉的？'],
      estimatedMin: Math.floor(warmupMin / 2),
      guestVisible: true,
    },
    {
      id: `q_${Date.now()}_3`,
      stage: 'core',
      question: `回到我们今天聊的「${baseSeed}」，你第一次意识到这件事非做不可（或必须改变）的具体瞬间是什么？`,
      intent: '挖出有画面感、有细节的转折故事，避免概括性回答',
      followUps: ['当时周围人的反应是什么？', '如果重来一次，那个节点你会做什么不同选择？'],
      estimatedMin: Math.round(coreMin * 0.35),
      guestVisible: true,
    },
    {
      id: `q_${Date.now()}_4`,
      stage: 'core',
      question: `在这件事推进过程中，哪一次踩坑或误判让你交了最贵的一笔“学费”？当时怎么扛过来的？`,
      intent: '获取真实脆弱面与复盘经验，提高节目干货密度',
      followUps: ['复盘来看，当时忽略了什么信号？', '后来建立了什么机制防止再犯？'],
      estimatedMin: Math.round(coreMin * 0.35),
      guestVisible: true,
    },
    {
      id: `q_${Date.now()}_5`,
      stage: 'core',
      question: `大家看到的都是结果，但在具体执行上，你每天/每周最看重的关键动作或指标是什么？`,
      intent: '把抽象方法论拉回可感知的工作流与工具细节',
      followUps: ['能举一个最近一周的真实工作切片吗？'],
      estimatedMin: Math.round(coreMin * 0.3),
      guestVisible: true,
    },
    {
      id: `q_${Date.now()}_6`,
      stage: 'counterpoint',
      question: `在${guestDomain}领域，现在行业里很流行一个说法，但你个人其实持保留甚至反对态度的是什么？`,
      intent: '制造观点张力与深度思辨，形成高光金句',
      followUps: ['为什么主流会那样认为？', '你的判断边界在哪里？'],
      estimatedMin: Math.ceil(counterMin / 2),
      guestVisible: true,
    },
    {
      id: `q_${Date.now()}_7`,
      stage: 'counterpoint',
      question: `如果台下坐着一位正准备进入这个领域的新人（或听众），你最想劝他别急着做什么？`,
      intent: '输出反常识建议，直接服务目标听众',
      followUps: ['那他第一周应该先验证什么？'],
      estimatedMin: Math.floor(counterMin / 2),
      guestVisible: true,
    },
    {
      id: `q_${Date.now()}_8`,
      stage: 'closing',
      question: `最后请给我们听友留一样你近期反复推荐的东西——可以是一本书、一部作品、一个工具或一句话。`,
      intent: '自然收尾并沉淀为 Shownotes 参考资料与听友互动钩子',
      followUps: ['它最近一次帮到你是什么时候？'],
      estimatedMin: closingMin,
      guestVisible: true,
    },
  ];

  const hostNames = hosts.map((h) => h.name).filter(Boolean);
  const tips: PlanInterviewTips = {
    guestHighlights,
    pastEpisodeOverlapNotes,
    pacingTips: [
      `总时长约 ${totalMin} 分钟：建议前 ${warmupMin} 分钟完成破冰定调，第 ${warmupMin}-${warmupMin + coreMin} 分钟深挖核心案例与踩坑。`,
      `如果嘉宾在某个案例上聊得特别展开，可适当压缩第 5 题，把时间留给观点碰撞与追问。`,
    ],
    sensitiveAvoidances: [
      '涉及未公开的商业数据、具体合作方敏感信息或前东家内部冲突时，提前与嘉宾确认可公开边界（可提醒剪辑阶段支持消音处理）。',
      '避免连续追问宏观概念定义，一旦嘉宾开始背书式总结，立刻用「能举个具体例子吗？」拉回故事现场。',
    ],
    breakthroughTechniques: [
      '如果嘉宾回答偏官方，可用「其实很多听众也好奇，当时内部是不是也有不同声音？」降低防备。',
      '对精彩金句及时给出一句复述确认（如「所以你的意思是……」），既帮听众抓重点，也方便后期做片头高光切片。',
    ],
    hostDivisionTips:
      hostNames.length >= 2
        ? [
            `双/多主播分工建议：${hostNames[0]} 负责主线推进与时间节奏把控，${hostNames[1]} 负责听众视角追问与适时反驳补充。`,
          ]
        : [
            '单主播控场建议：在核心深挖段每 10 分钟做一次小结过渡，帮助听众跟上逻辑脉络。',
          ],
  };

  const interviewMap = buildLocalInterviewMap({
    plan,
    hosts,
    guests,
    questions,
    topicSuggestions,
  });

  return {
    guestHighlights,
    pastEpisodeOverlapNotes,
    topicSuggestions,
    questions,
    interviewMap,
    tips,
  };
}

export function buildGuestOutlineSummary(
  plan: EpisodePlan,
  hosts: PersonProfile[],
  guests: PersonProfile[],
  showTitle?: string
): {
  title: string;
  showTitle: string;
  hostNames: string[];
  guestNames: string[];
  visibleQuestions: PlanQuestionItem[];
  visibleMaterials: PlanMaterialItem[];
} {
  return {
    title: (plan.selectedTopicTitle || '').trim() || plan.title.trim() || '本期播客录制大纲',
    showTitle: showTitle?.trim() || '播客节目',
    hostNames: hosts.map((h) => h.name),
    guestNames: guests.map((g) => g.name),
    visibleQuestions: plan.questions.filter((q) => q.guestVisible !== false),
    visibleMaterials: plan.materials,
  };
}

export function formatGuestOutlineMarkdown(
  plan: EpisodePlan,
  hosts: PersonProfile[],
  guests: PersonProfile[],
  showTitle?: string
): string {
  const meta = buildGuestOutlineSummary(plan, hosts, guests, showTitle);
  const lines: string[] = [
    `# ${meta.title}`,
    '',
    `- **所属节目**：${meta.showTitle}`,
    `- **主持人**：${meta.hostNames.join('、') || '待定'}`,
    `- **本期嘉宾**：${meta.guestNames.join('、') || '待定'}`,
    `- **预计时长**：约 ${plan.estimatedDurationMin || 60} 分钟`,
    plan.plannedRecordDate ? `- **拟录制时间**：${plan.plannedRecordDate}` : '',
    '',
    '## 一、本期对谈方向',
    plan.initialIdea.trim() || '围绕嘉宾一线实践经历与核心观点展开轻松对谈。',
    '',
  ].filter((l) => l !== '');

  if (plan.guestNotes.trim()) {
    lines.push('## 二、给嘉宾的录前说明', plan.guestNotes.trim(), '');
  }

  lines.push('## 拟讨论问题提纲（录制时会随对谈自然展开，不必逐字背诵）', '');

  const stageOrder: PlanQuestionStage[] = ['warmup', 'core', 'counterpoint', 'closing'];
  for (const stage of stageOrder) {
    const items = meta.visibleQuestions.filter((q) => q.stage === stage);
    if (items.length === 0) continue;
    lines.push(`### ${QUESTION_STAGE_LABELS[stage]}`, '');
    items.forEach((q, idx) => {
      lines.push(`${idx + 1}. **${q.question}**（约 ${q.estimatedMin} 分钟）`);
      if (q.followUps.length > 0) {
        lines.push(`   - 可能追问：${q.followUps.join(' / ')}`);
      }
    });
    lines.push('');
  }

  if (meta.visibleMaterials.length > 0) {
    lines.push('## 参考资料与背景链接', '');
    for (const m of meta.visibleMaterials) {
      lines.push(`- ${m.title}${m.url ? ` (${m.url})` : ''}${m.summary ? ` — ${m.summary}` : ''}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function formatGuestOutlinePlainText(
  plan: EpisodePlan,
  hosts: PersonProfile[],
  guests: PersonProfile[],
  showTitle?: string
): string {
  return formatGuestOutlineMarkdown(plan, hosts, guests, showTitle)
    .replace(/^#{1,3}\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .trim();
}

export function buildGuestOutlineHtml(
  plan: EpisodePlan,
  hosts: PersonProfile[],
  guests: PersonProfile[],
  showTitle?: string
): string {
  const meta = buildGuestOutlineSummary(plan, hosts, guests, showTitle);
  const esc = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const stageOrder: PlanQuestionStage[] = ['warmup', 'core', 'counterpoint', 'closing'];
  const stageSections = stageOrder
    .map((stage) => {
      const items = meta.visibleQuestions.filter((q) => q.stage === stage);
      if (items.length === 0) return '';
      const lis = items
        .map(
          (q) => `
          <div class="q-card">
            <div class="q-title">${esc(q.question)} <span class="q-min">约 ${q.estimatedMin} 分钟</span></div>
            ${
              q.followUps.length > 0
                ? `<div class="q-follow">可能追问：${esc(q.followUps.join(' / '))}</div>`
                : ''
            }
          </div>`
        )
        .join('');
      return `<section><h2>${esc(QUESTION_STAGE_LABELS[stage])}</h2>${lis}</section>`;
    })
    .join('');

  const materialsHtml =
    meta.visibleMaterials.length > 0
      ? `<section><h2>参考资料</h2><ul>${meta.visibleMaterials
          .map(
            (m) =>
              `<li><strong>${esc(m.title)}</strong>${
                m.url ? ` — <a href="${esc(m.url)}" target="_blank" rel="noreferrer">${esc(m.url)}</a>` : ''
              }${m.summary ? `<p>${esc(m.summary)}</p>` : ''}</li>`
          )
          .join('')}</ul></section>`
      : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(meta.title)} - 嘉宾录制大纲</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 32px 16px; line-height: 1.65; }
    .container { max-width: 760px; margin: 0 auto; background: #fff; border-radius: 16px; padding: 32px; box-shadow: 0 8px 30px rgba(15,23,42,0.06); border: 1px solid #e2e8f0; }
    .badge { display: inline-block; font-size: 12px; padding: 4px 10px; border-radius: 999px; background: #eff6ff; color: #1d4ed8; font-weight: 600; margin-bottom: 12px; }
    h1 { margin: 0 0 12px; font-size: 24px; line-height: 1.35; }
    .meta { color: #475569; font-size: 14px; margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px solid #e2e8f0; }
    h2 { font-size: 17px; margin: 24px 0 12px; color: #1e293b; border-left: 4px solid #3b82f6; padding-left: 10px; }
    .q-card { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 14px; margin-bottom: 10px; }
    .q-title { font-weight: 600; font-size: 15px; color: #0f172a; }
    .q-min { font-size: 12px; font-weight: 500; color: #64748b; margin-left: 6px; }
    .q-follow { font-size: 13px; color: #475569; margin-top: 6px; }
    .note-box { background: #fffbeb; border: 1px solid #fde68a; border-radius: 10px; padding: 12px 14px; font-size: 14px; color: #78350f; }
    footer { margin-top: 28px; font-size: 12px; color: #94a3b8; text-align: center; }
  </style>
</head>
<body>
  <div class="container">
    <div class="badge">${esc(meta.showTitle)} · 嘉宾录制大纲</div>
    <h1>${esc(meta.title)}</h1>
    <div class="meta">
      主持人：${esc(meta.hostNames.join('、') || '待定')} &nbsp;|&nbsp;
      嘉宾：${esc(meta.guestNames.join('、') || '待定')} &nbsp;|&nbsp;
      预计时长：约 ${plan.estimatedDurationMin || 60} 分钟
      ${plan.plannedRecordDate ? ` &nbsp;|&nbsp; 拟录制：${esc(plan.plannedRecordDate)}` : ''}
    </div>
    ${plan.initialIdea.trim() ? `<section><h2>对谈方向</h2><p>${esc(plan.initialIdea.trim())}</p></section>` : ''}
    ${plan.guestNotes.trim() ? `<section><h2>录前说明</h2><div class="note-box">${esc(plan.guestNotes.trim())}</div></section>` : ''}
    ${stageSections}
    ${materialsHtml}
    <footer>由 声裁 PodCraft Studio 生成 · 仅供本期嘉宾录前沟通参考</footer>
  </div>
</body>
</html>`;
}

export function buildGuestOutlineCloudSections(
  plan: EpisodePlan,
  hosts: PersonProfile[],
  guests: PersonProfile[],
  showTitle?: string
): Array<{
  id: string;
  speakerName: string;
  speakerColor: string;
  chapterTitle: string;
  paragraphs: Array<{ id: string; timeLabel: string; text: string }>;
}> {
  const meta = buildGuestOutlineSummary(plan, hosts, guests, showTitle);
  const sections: Array<{
    id: string;
    speakerName: string;
    speakerColor: string;
    chapterTitle: string;
    paragraphs: Array<{ id: string; timeLabel: string; text: string }>;
  }> = [
    {
      id: 'outline_overview',
      speakerName: '节目信息',
      speakerColor: '#3b82f6',
      chapterTitle: '本期对谈概览',
      paragraphs: [
        {
          id: 'p_overview_1',
          timeLabel: '主题',
          text: `${meta.title}（${meta.showTitle}）`,
        },
        {
          id: 'p_overview_2',
          timeLabel: '阵容',
          text: `主持人：${meta.hostNames.join('、') || '待定'}；嘉宾：${meta.guestNames.join('、') || '待定'}；预计时长约 ${plan.estimatedDurationMin || 60} 分钟`,
        },
        ...(plan.initialIdea.trim()
          ? [
              {
                id: 'p_overview_3',
                timeLabel: '方向',
                text: plan.initialIdea.trim(),
              },
            ]
          : []),
        ...(plan.guestNotes.trim()
          ? [
              {
                id: 'p_overview_4',
                timeLabel: '说明',
                text: plan.guestNotes.trim(),
              },
            ]
          : []),
      ],
    },
  ];

  const stageOrder: PlanQuestionStage[] = ['warmup', 'core', 'counterpoint', 'closing'];
  for (const stage of stageOrder) {
    const items = meta.visibleQuestions.filter((q) => q.stage === stage);
    if (items.length === 0) continue;
    sections.push({
      id: `outline_stage_${stage}`,
      speakerName: QUESTION_STAGE_LABELS[stage],
      speakerColor: '#10b981',
      chapterTitle: QUESTION_STAGE_LABELS[stage],
      paragraphs: items.map((q, idx) => ({
        id: `p_${q.id}`,
        timeLabel: `Q${idx + 1} · ${q.estimatedMin}m`,
        text:
          q.followUps.length > 0
            ? `${q.question}\n（可能追问：${q.followUps.join(' / ')}）`
            : q.question,
      })),
    });
  }

  if (meta.visibleMaterials.length > 0) {
    sections.push({
      id: 'outline_materials',
      speakerName: '参考资料',
      speakerColor: '#f59e0b',
      chapterTitle: '背景资料与链接',
      paragraphs: meta.visibleMaterials.map((m, idx) => ({
        id: `p_mat_${m.id}`,
        timeLabel: `#${idx + 1}`,
        text: `${m.title}${m.url ? ` - ${m.url}` : ''}${m.summary ? `\n${m.summary}` : ''}`,
      })),
    });
  }

  return sections;
}

export function buildLivePrepFromEpisodePlan(
  plan: EpisodePlan,
  hosts: PersonProfile[],
  guests: PersonProfile[]
): LiveSessionPrep {
  const hostName = hosts[0]?.name || '主持人';
  const guestNames = guests.map((g) => g.name).filter(Boolean);
  const profileGuestBg = guests
    .map((g) => `${g.name}${g.title ? `（${g.title}）` : ''}：${g.bio || g.notableWorks || ''}`)
    .join('\n');
  const guestBg = [plan.guestBackground?.trim(), profileGuestBg.trim()]
    .filter(Boolean)
    .join('\n');
  const resolvedTitle = (plan.selectedTopicTitle || '').trim() || plan.title.trim() || '新期访谈录制';

  return {
    scenario: 'interview',
    title: resolvedTitle,
    topic: (plan.selectedTopicTitle || '').trim() || plan.initialIdea.trim() || plan.title,
    goals: (plan.targetAudience || '').trim() ? `面向听众：${(plan.targetAudience || '').trim()}` : '',
    counterpartName: guestNames[0] || '嘉宾',
    counterpartNames: guestNames.length > 0 ? guestNames : undefined,
    counterpartBackground: guestBg,
    selfName: hostName,
    speakerCount: Math.max(2, hosts.length + guests.length),
    firstSpeakerId: 'sp_self',
    hasHost: true,
    asrEngine: 'auto',
    outline: plan.questions.map((q) => ({
      id: q.id,
      text: q.question,
    })),
    referenceMaterials: plan.materials
      .map((m) => `${m.title}${m.summary ? `：${m.summary}` : ''}`)
      .join('\n'),
  };
}

/**
 * 根据工程当前所处的工作区布局或生命周期阶段，映射为最近一次操作记录。
 */
export function resolveOperationForWorkspaceLayout(
  layout?: WorkspaceLayoutMode,
  fallbackStage?: EpisodeLifecycleStage
): { stage: EpisodeLifecycleStage; label: string } {
  switch (layout) {
    case 'plan':
      return { stage: 'outline', label: '保存大纲' };
    case 'record':
      return { stage: 'recording', label: '保存录制' };
    case 'transcript':
      return { stage: 'transcript', label: '保存对稿' };
    case 'publish':
      return { stage: 'review', label: '保存 Shownotes' };
    case 'multitrack':
    case 'intro':
    case 'outro':
      return { stage: 'editing', label: '保存剪辑' };
    default:
      break;
  }

  switch (fallbackStage) {
    case 'outline':
      return { stage: 'outline', label: '保存大纲' };
    case 'recording':
      return { stage: 'recording', label: '保存录制' };
    case 'transcript':
      return { stage: 'transcript', label: '保存对稿' };
    case 'editing':
      return { stage: 'editing', label: '保存剪辑' };
    case 'review':
      return { stage: 'review', label: '保存 Shownotes' };
    case 'published':
      return { stage: 'published', label: '发布单集' };
    default:
      return { stage: 'editing', label: '保存剪辑' };
  }
}

/**
 * 为指定策划单（优先按 planId，其次按 linkedProjectPath 回退匹配）记录最近一次操作，并持久化刷新首页。
 */
export function recordPlanOperation(
  target: { planId?: string | null; projectFilePath?: string | null },
  operation: { stage: EpisodeLifecycleStage; label: string; at?: string }
): boolean {
  const cleanPlanId = (target.planId || '').trim();
  const cleanProjectPath = (target.projectFilePath || '').trim();
  if (!cleanPlanId && !cleanProjectPath) return false;

  const studio = loadPlanningStudioState();
  let idx = cleanPlanId ? studio.plans.findIndex((p) => p.id === cleanPlanId) : -1;
  if (idx < 0 && cleanProjectPath) {
    idx = studio.plans.findIndex(
      (p) => (p.linkedProjectPath || '').trim() === cleanProjectPath
    );
  }
  if (idx < 0) return false;

  const nowIso = operation.at?.trim() || new Date().toISOString();
  const nextOp: PlanLastOperation = {
    stage: operation.stage,
    label: operation.label,
    at: nowIso,
  };
  const nextPlans = [...studio.plans];
  nextPlans[idx] = {
    ...studio.plans[idx],
    lastOperation: nextOp,
    updatedAt: nowIso,
  };

  savePlanningStudioState({
    ...studio,
    plans: nextPlans,
    updatedAt: nowIso,
  });
  return true;
}

/**
 * 将录制阶段产生的文件夹、录制文件与工程路径同步回写到对应的节目规划单。
 */
export function syncRecordingArtifactsToPlan(
  planId: string | undefined | null,
  payload: {
    recordingDir?: string | null;
    recordingFiles?: string[] | null;
    projectFilePath?: string | null;
    projectTitle?: string | null;
    advanceStageTo?: EpisodeLifecycleStage;
    operation?: { stage: EpisodeLifecycleStage; label: string; at?: string };
  }
): boolean {
  const cleanPlanId = (planId || '').trim();
  const cleanProjectPath = (payload.projectFilePath || '').trim();
  if (!cleanPlanId && !cleanProjectPath) return false;
  const studio = loadPlanningStudioState();
  let idx = cleanPlanId ? studio.plans.findIndex((p) => p.id === cleanPlanId) : -1;
  if (idx < 0 && cleanProjectPath) {
    idx = studio.plans.findIndex(
      (p) => (p.linkedProjectPath || '').trim() === cleanProjectPath
    );
  }
  if (idx < 0) return false;

  const target = studio.plans[idx];
  const nextDir = payload.recordingDir?.trim() || target.linkedRecordingDir || '';
  const incomingFiles = (payload.recordingFiles || [])
    .map((f) => f.trim())
    .filter(Boolean);
  const mergedFiles = Array.from(
    new Set([...(target.linkedRecordingFiles || []).filter(Boolean), ...incomingFiles])
  );
  const nextProjectPath = payload.projectFilePath?.trim() || target.linkedProjectPath || '';
  const nextProjectTitle =
    payload.projectTitle?.trim() ||
    (nextProjectPath ? nextProjectPath.split(/[/\\]/).pop() || '' : '') ||
    target.linkedProjectTitle ||
    '';

  const shouldAdvanceToRecording =
    mergedFiles.length > 0 &&
    (target.status === 'draft' ||
      target.status === 'outlined' ||
      target.status === 'guest_shared' ||
      target.status === 'ready_to_record' ||
      target.status === 'outline');

  const nextStatus =
    payload.advanceStageTo ?? (shouldAdvanceToRecording ? 'recording' : target.status);

  const nowIso = payload.operation?.at?.trim() || new Date().toISOString();
  const updatedPlan: EpisodePlan = {
    ...target,
    linkedRecordingDir: nextDir,
    linkedRecordingFiles: mergedFiles,
    linkedProjectPath: nextProjectPath,
    linkedProjectTitle: nextProjectTitle,
    status: nextStatus,
    ...(payload.operation
      ? {
          lastOperation: {
            stage: payload.operation.stage,
            label: payload.operation.label,
            at: nowIso,
          },
        }
      : {}),
    updatedAt: nowIso,
  };

  const nextPlans = [...studio.plans];
  nextPlans[idx] = updatedPlan;
  savePlanningStudioState({
    ...studio,
    plans: nextPlans,
    updatedAt: nowIso,
  });
  return true;
}

