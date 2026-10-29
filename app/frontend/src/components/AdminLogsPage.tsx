import { useCallback, useEffect, useState } from 'react';
import { cn } from '../lib/cn';
import { ApiClientError } from '../services/api';
import {
  fetchAdminSession,
  fetchAgentLogs,
  loginAdmin,
  logoutAdmin,
  updateAgentLogReview,
} from '../services/adminLogsApi';
import type {
  AdminSession,
  AgentLogFilterState,
  AgentLogItem,
  AgentLogListResponse,
  AgentLogTripStatus,
  ReviewVerdict,
} from '../types/adminLogs';

const DEFAULT_FILTERS: AgentLogFilterState = {
  q: '',
  llmStatus: '',
  tripStatus: '',
  reviewVerdict: '',
  provider: '',
  limit: 25,
  offset: 0,
};

const VERDICT_OPTIONS: ReadonlyArray<{ value: ReviewVerdict; label: string }> = [
  { value: 'unreviewed', label: 'Chưa đánh giá' },
  { value: 'correct', label: 'Trả lời đúng' },
  { value: 'partial', label: 'Đúng một phần' },
  { value: 'incorrect', label: 'Trả lời sai' },
];

function formatDateTime(isoValue: string | null): string {
  if (!isoValue) {
    return '-';
  }
  const parsed = new Date(isoValue);
  if (Number.isNaN(parsed.getTime())) {
    return isoValue;
  }
  return parsed.toLocaleString('vi-VN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatPrettyRawResponse(rawText: string | null): string {
  if (!rawText) {
    return '(Không có raw response)';
  }
  const trimmed = rawText.trim();
  const unwrapped = trimmed.startsWith('```')
    ? trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
    : trimmed;
  try {
    const parsed: unknown = JSON.parse(unwrapped);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return rawText;
  }
}

function formatJsonBlock(value: unknown): string {
  if (value === null || value === undefined) {
    return '(Không có dữ liệu)';
  }
  return JSON.stringify(value, null, 2);
}

function getVerdictBadgeClass(verdict: ReviewVerdict): string {
  switch (verdict) {
    case 'correct':
      return 'border-brand-border bg-brand-soft text-brand';
    case 'incorrect':
      return 'border-danger-border bg-danger-soft text-danger';
    case 'partial':
      return 'border-warning-border bg-warning-soft text-warning';
    default:
      return 'border-line bg-surface-soft text-muted';
  }
}

function getVerdictLabel(verdict: ReviewVerdict): string {
  const matched = VERDICT_OPTIONS.find((item) => item.value === verdict);
  return matched ? matched.label : verdict;
}

function getTripStatusBadgeClass(status: AgentLogTripStatus): string {
  switch (status) {
    case 'planned':
      return 'border-brand-border bg-brand-soft text-brand';
    case 'needs_disambiguation':
      return 'border-warning-border bg-warning-soft text-warning';
    default:
      return 'border-danger-border bg-danger-soft text-danger';
  }
}

export function AdminLogsPage() {
  const [session, setSession] = useState<AdminSession | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [username, setUsername] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginSubmitting, setLoginSubmitting] = useState<boolean>(false);

  const [filters, setFilters] = useState<AgentLogFilterState>(DEFAULT_FILTERS);
  const [searchDraft, setSearchDraft] = useState<string>('');
  const [providerDraft, setProviderDraft] = useState<string>('');
  const [logsResponse, setLogsResponse] = useState<AgentLogListResponse | null>(null);
  const [logsLoading, setLogsLoading] = useState<boolean>(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);

  const [reviewVerdictDraft, setReviewVerdictDraft] = useState<ReviewVerdict>('unreviewed');
  const [reviewNoteDraft, setReviewNoteDraft] = useState<string>('');
  const [reviewSaving, setReviewSaving] = useState<boolean>(false);
  const [reviewMessage, setReviewMessage] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchAdminSession(controller.signal)
      .then((activeSession) => {
        setSession(activeSession);
        setLoginError(null);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        setSession(null);
      })
      .finally(() => {
        setAuthChecking(false);
      });

    return () => {
      controller.abort();
    };
  }, []);

  const loadLogs = useCallback(
    async (activeFilters: AgentLogFilterState, signal?: AbortSignal): Promise<void> => {
      setLogsLoading(true);
      setLogsError(null);
      try {
        const result = await fetchAgentLogs(activeFilters, signal);
        setLogsResponse(result);
        setSelectedLogId((prevId) => {
          if (prevId && result.items.some((item) => item.id === prevId)) {
            return prevId;
          }
          return result.items[0]?.id ?? null;
        });
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        if (err instanceof ApiClientError && (err.code === 'ADMIN_UNAUTHORIZED' || err.code === 'ADMIN_SESSION_EXPIRED')) {
          setSession(null);
          return;
        }
        const message = err instanceof Error ? err.message : 'Không thể tải danh sách log.';
        setLogsError(message);
      } finally {
        setLogsLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!session) {
      return;
    }
    const controller = new AbortController();
    void loadLogs(filters, controller.signal);
    return () => {
      controller.abort();
    };
  }, [filters, loadLogs, session]);

  const selectedLog: AgentLogItem | null =
    logsResponse?.items.find((item) => item.id === selectedLogId) ?? null;

  const selectedLogIdValue = selectedLog?.id ?? null;
  const selectedLogVerdict = selectedLog?.review_verdict ?? 'unreviewed';
  const selectedLogNote = selectedLog?.review_note ?? '';

  useEffect(() => {
    if (!selectedLogIdValue) {
      return;
    }
    setReviewVerdictDraft(selectedLogVerdict);
    setReviewNoteDraft(selectedLogNote);
    setReviewMessage(null);
  }, [selectedLogIdValue, selectedLogNote, selectedLogVerdict]);

  const handleLoginSubmit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
      event.preventDefault();
      if (!username.trim() || !password) {
        setLoginError('Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.');
        return;
      }
      setLoginSubmitting(true);
      setLoginError(null);
      try {
        const createdSession = await loginAdmin(username.trim(), password);
        setSession(createdSession);
        setPassword('');
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Đăng nhập thất bại.';
        setLoginError(message);
      } finally {
        setLoginSubmitting(false);
      }
    },
    [password, username],
  );

  const handleLogout = useCallback(async (): Promise<void> => {
    try {
      await logoutAdmin();
    } finally {
      setSession(null);
      setLogsResponse(null);
      setSelectedLogId(null);
    }
  }, []);

  const handleSearchSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>): void => {
      event.preventDefault();
      setFilters((prev) => ({
        ...prev,
        q: searchDraft,
        provider: providerDraft,
        offset: 0,
      }));
    },
    [providerDraft, searchDraft],
  );

  const handleResetFilters = useCallback((): void => {
    setSearchDraft('');
    setProviderDraft('');
    setFilters(DEFAULT_FILTERS);
  }, []);

  const handleSaveReview = useCallback(
    async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
      event.preventDefault();
      if (!selectedLog) {
        return;
      }
      setReviewSaving(true);
      setReviewMessage(null);
      try {
        const updated = await updateAgentLogReview(selectedLog.id, {
          review_verdict: reviewVerdictDraft,
          review_note: reviewNoteDraft.trim() || null,
        });
        setLogsResponse((prev) => {
          if (!prev) {
            return prev;
          }
          return {
            ...prev,
            items: prev.items.map((item) => (item.id === updated.id ? updated : item)),
          };
        });
        await loadLogs(filters);
        setReviewMessage('Đã lưu đánh giá.');
      } catch (err: unknown) {
        if (err instanceof ApiClientError && (err.code === 'ADMIN_UNAUTHORIZED' || err.code === 'ADMIN_SESSION_EXPIRED')) {
          setSession(null);
          return;
        }
        setReviewMessage(err instanceof Error ? err.message : 'Không thể lưu đánh giá.');
      } finally {
        setReviewSaving(false);
      }
    },
    [filters, loadLogs, reviewNoteDraft, reviewVerdictDraft, selectedLog],
  );

  if (authChecking) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-canvas p-4 text-ink">
        <div className="rounded-2xl border border-line bg-surface px-6 py-4 text-body">
          Đang kiểm tra phiên quản trị...
        </div>
      </main>
    );
  }

  if (!session) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-canvas p-4 text-ink">
        <section className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 shadow-lg">
          <div className="mb-5 space-y-1">
            <span className="inline-flex rounded-md bg-brand-soft px-2 py-0.5 text-body font-bold tracking-wide text-brand">
              STOPRA ADMIN
            </span>
            <h1 className="text-xl font-semibold text-ink">
              Đăng nhập điều tra Log Agent
            </h1>
            <p className="text-body text-muted">
              Yêu cầu tài khoản quản trị để xem prompt, phản hồi thô từ LLM và kết quả phân giải địa điểm.
            </p>
          </div>

          <form onSubmit={(e) => void handleLoginSubmit(e)} className="space-y-4">
            <div>
              <label htmlFor="admin-username" className="mb-1.5 block text-body font-medium text-muted">
                Tên đăng nhập
              </label>
              <input
                id="admin-username"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                className="min-h-11 w-full rounded-xl border border-line bg-surface-muted px-3 py-2.5 text-body text-ink outline-none focus-visible:border-brand-border"
                placeholder="Nhập tên tài khoản admin"
              />
            </div>

            <div>
              <label htmlFor="admin-password" className="mb-1.5 block text-body font-medium text-muted">
                Mật khẩu
              </label>
              <input
                id="admin-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="min-h-11 w-full rounded-xl border border-line bg-surface-muted px-3 py-2.5 text-body text-ink outline-none focus-visible:border-brand-border"
                placeholder="Nhập mật khẩu"
              />
            </div>

            {loginError ? (
              <div
                role="alert"
                className="rounded-xl border border-danger-border bg-danger-soft px-3 py-2 text-body text-danger"
              >
                {loginError}
              </div>
            ) : null}

            <button
              type="submit"
              disabled={loginSubmitting}
              className="min-h-12 w-full rounded-xl bg-brand px-4 py-2.5 text-body font-semibold text-white transition hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-ring disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loginSubmitting ? 'Đang xác thực...' : 'Đăng nhập'}
            </button>
          </form>
        </section>
      </main>
    );
  }

  const summary = logsResponse?.summary;
  const items = logsResponse?.items ?? [];
  const total = logsResponse?.total ?? 0;
  const currentPage = Math.floor(filters.offset / filters.limit) + 1;
  const totalPages = Math.max(1, Math.ceil(total / filters.limit));

  return (
    <main className="flex min-h-dvh flex-col bg-canvas text-ink">
      <header className="border-b border-line bg-surface px-4 py-3">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="rounded-md bg-brand-soft px-2 py-0.5 text-body font-bold tracking-wide text-brand">
              STOPRA ADMIN
            </span>
            <div>
              <h1 className="text-lg font-semibold text-ink">
                Điều tra Log phản hồi Agent
              </h1>
              <p className="text-body text-muted">
                Quản trị viên: {session.username}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadLogs(filters)}
              disabled={logsLoading}
              className="min-h-11 rounded-xl border border-line bg-surface-soft px-3 text-body font-medium text-ink transition hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-brand-ring disabled:opacity-50"
            >
              {logsLoading ? 'Đang tải...' : 'Làm mới'}
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="min-h-11 rounded-xl border border-danger-border bg-danger-soft px-3 text-body font-medium text-danger transition hover:bg-danger-soft-hover focus-visible:outline-2 focus-visible:outline-danger"
            >
              Đăng xuất
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-4 p-4">
        {summary ? (
          <section aria-label="Thống kê log agent" className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-xl border border-line bg-surface p-3">
              <div className="text-body text-muted">Tổng số log</div>
              <div className="mt-1 text-lg font-semibold text-ink">{summary.total}</div>
            </div>
            <div className="rounded-xl border border-line bg-surface p-3">
              <div className="text-body text-muted">Chưa đánh giá</div>
              <div className="mt-1 text-lg font-semibold text-ink">{summary.unreviewed}</div>
            </div>
            <div className="rounded-xl border border-brand-border bg-brand-soft p-3">
              <div className="text-body text-brand">Trả lời đúng</div>
              <div className="mt-1 text-lg font-semibold text-brand">{summary.correct}</div>
            </div>
            <div className="rounded-xl border border-warning-border bg-warning-soft p-3">
              <div className="text-body text-warning">Đúng một phần</div>
              <div className="mt-1 text-lg font-semibold text-warning">{summary.partial}</div>
            </div>
            <div className="rounded-xl border border-danger-border bg-danger-soft p-3">
              <div className="text-body text-danger">Trả lời sai</div>
              <div className="mt-1 text-lg font-semibold text-danger">{summary.incorrect}</div>
            </div>
            <div className="rounded-xl border border-danger-border bg-surface p-3">
              <div className="text-body text-muted">Lỗi LLM</div>
              <div className="mt-1 text-lg font-semibold text-danger">{summary.llm_errors}</div>
            </div>
          </section>
        ) : null}

        <form
          onSubmit={handleSearchSubmit}
          className="grid grid-cols-1 gap-2.5 rounded-2xl border border-line bg-surface p-3 md:grid-cols-6"
        >
          <input
            type="text"
            value={searchDraft}
            onChange={(event) => setSearchDraft(event.target.value)}
            placeholder="Tìm prompt, raw response, request_id..."
            className="min-h-11 rounded-xl border border-line bg-surface-muted px-3 text-body text-ink outline-none focus-visible:border-brand-border md:col-span-2"
          />

          <select
            aria-label="Lọc theo đánh giá"
            value={filters.reviewVerdict}
            onChange={(event) =>
              setFilters((prev) => ({
                ...prev,
                reviewVerdict: event.target.value as '' | ReviewVerdict,
                offset: 0,
              }))
            }
            className="min-h-11 rounded-xl border border-line bg-surface-muted px-3 text-body text-ink outline-none focus-visible:border-brand-border"
          >
            <option value="">Tất cả đánh giá</option>
            {VERDICT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Lọc theo trạng thái xử lý"
            value={filters.tripStatus}
            onChange={(event) =>
              setFilters((prev) => ({
                ...prev,
                tripStatus: event.target.value as '' | AgentLogTripStatus,
                offset: 0,
              }))
            }
            className="min-h-11 rounded-xl border border-line bg-surface-muted px-3 text-body text-ink outline-none focus-visible:border-brand-border"
          >
            <option value="">Tất cả trạng thái</option>
            <option value="planned">planned</option>
            <option value="needs_disambiguation">needs_disambiguation</option>
            <option value="llm_error">llm_error</option>
            <option value="routing_error">routing_error</option>
          </select>

          <input
            type="text"
            value={providerDraft}
            onChange={(event) => setProviderDraft(event.target.value)}
            placeholder="Provider (vd: bedrock)"
            className="min-h-11 rounded-xl border border-line bg-surface-muted px-3 text-body text-ink outline-none focus-visible:border-brand-border"
          />

          <div className="flex gap-2">
            <button
              type="submit"
              className="min-h-11 flex-1 rounded-xl bg-brand px-3 text-body font-semibold text-white transition hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-brand-ring"
            >
              Lọc
            </button>
            <button
              type="button"
              onClick={handleResetFilters}
              className="min-h-11 rounded-xl border border-line bg-surface-soft px-3 text-body font-medium text-ink transition hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-brand-ring"
            >
              Đặt lại
            </button>
          </div>
        </form>

        {logsError ? (
          <div
            role="alert"
            className="rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-body text-danger"
          >
            {logsError}
          </div>
        ) : null}

        <div className="grid flex-1 grid-cols-1 gap-4 lg:grid-cols-12">
          <section className="flex flex-col rounded-2xl border border-line bg-surface lg:col-span-5">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <h2 className="text-body font-semibold uppercase tracking-wider text-muted">
                Danh sách Trace ({total})
              </h2>
              <span className="text-body text-muted">
                Trang {currentPage}/{totalPages}
              </span>
            </div>

            <div className="max-h-[65dvh] flex-1 divide-y divide-line overflow-y-auto">
              {items.length === 0 ? (
                <div className="p-6 text-center text-body text-muted">
                  {logsLoading ? 'Đang tải log...' : 'Chưa có log agent nào khớp bộ lọc.'}
                </div>
              ) : (
                items.map((item) => {
                  const isSelected = item.id === selectedLogId;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedLogId(item.id)}
                      className={cn(
                        'w-full space-y-2 px-4 py-3 text-left transition hover:bg-surface-hover focus-visible:bg-surface-soft focus-visible:outline-none',
                        isSelected && 'bg-surface-soft ring-1 ring-inset ring-brand-ring',
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="text-body text-muted">
                          {formatDateTime(item.created_at)}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <span
                            className={cn(
                              'rounded-md border px-1.5 py-0.5 text-body font-medium',
                              getTripStatusBadgeClass(item.trip_status),
                            )}
                          >
                            {item.trip_status}
                          </span>
                          <span
                            className={cn(
                              'rounded-md border px-1.5 py-0.5 text-body font-medium',
                              getVerdictBadgeClass(item.review_verdict),
                            )}
                          >
                            {getVerdictLabel(item.review_verdict)}
                          </span>
                        </div>
                      </div>

                      <p className="line-clamp-2 text-body font-medium text-ink">
                        {item.raw_prompt}
                      </p>

                      <div className="flex flex-wrap items-center gap-2 text-body text-muted">
                        <span>Provider: {item.llm_provider ?? '-'}</span>
                        <span>|</span>
                        <span>{item.llm_latency_ms.toFixed(0)} ms</span>
                        {item.error_code ? (
                          <span className="text-danger">| {item.error_code}</span>
                        ) : null}
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-between border-t border-line px-4 py-2.5">
              <button
                type="button"
                disabled={filters.offset === 0 || logsLoading}
                onClick={() =>
                  setFilters((prev) => ({
                    ...prev,
                    offset: Math.max(0, prev.offset - prev.limit),
                  }))
                }
                className="min-h-11 rounded-lg border border-line bg-surface-soft px-3 text-body text-ink transition hover:bg-surface-hover disabled:opacity-40"
              >
                Trang trước
              </button>
              <button
                type="button"
                disabled={filters.offset + filters.limit >= total || logsLoading}
                onClick={() =>
                  setFilters((prev) => ({
                    ...prev,
                    offset: prev.offset + prev.limit,
                  }))
                }
                className="min-h-11 rounded-lg border border-line bg-surface-soft px-3 text-body text-ink transition hover:bg-surface-hover disabled:opacity-40"
              >
                Trang sau
              </button>
            </div>
          </section>

          <section className="rounded-2xl border border-line bg-surface p-4 lg:col-span-7">
            {!selectedLog ? (
              <div className="flex h-full min-h-[240px] items-center justify-center text-body text-muted">
                Chọn một bản ghi log ở cột bên trái để kiểm tra chi tiết câu trả lời của agent.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
                  <div className="space-y-1">
                    <div className="text-body font-semibold text-ink">
                      Chi tiết thực thi Agent
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-body text-muted">
                      <span>Request ID: {selectedLog.request_id}</span>
                      <span>Provider: {selectedLog.llm_provider ?? '-'}</span>
                      <span>Model: {selectedLog.llm_model ?? '-'}</span>
                      <span>Latency: {selectedLog.llm_latency_ms.toFixed(1)} ms</span>
                      <span>GPS: {selectedLog.has_current_location ? 'Có' : 'Không'}</span>
                      {selectedLog.trip_id ? <span>Trip ID: {selectedLog.trip_id}</span> : null}
                    </div>
                  </div>
                  <span
                    className={cn(
                      'rounded-md border px-2 py-0.5 text-body font-medium',
                      getTripStatusBadgeClass(selectedLog.trip_status),
                    )}
                  >
                    {selectedLog.trip_status}
                  </span>
                </div>

                <div>
                  <h3 className="mb-1 text-body font-semibold text-muted">
                    Prompt người dùng nhập
                  </h3>
                  <div className="rounded-xl border border-line bg-surface-muted p-3 text-body text-ink">
                    {selectedLog.raw_prompt}
                  </div>
                </div>

                {selectedLog.error_code || selectedLog.error_message ? (
                  <div className="rounded-xl border border-danger-border bg-danger-soft p-3 text-body text-danger">
                    <div className="font-semibold">Lỗi: {selectedLog.error_code ?? 'UNKNOWN'}</div>
                    {selectedLog.error_message ? (
                      <div className="mt-1">{selectedLog.error_message}</div>
                    ) : null}
                  </div>
                ) : null}

                <form
                  onSubmit={(e) => void handleSaveReview(e)}
                  className="space-y-3 rounded-xl border border-line bg-surface-muted p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-body font-semibold text-ink">
                      Đánh giá câu trả lời của Agent
                    </h3>
                    {selectedLog.reviewed_by ? (
                      <span className="text-body text-muted">
                        Đánh giá bởi {selectedLog.reviewed_by} lúc {formatDateTime(selectedLog.reviewed_at)}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {VERDICT_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setReviewVerdictDraft(opt.value)}
                        className={cn(
                          'min-h-11 rounded-lg border px-3 text-body font-medium transition',
                          reviewVerdictDraft === opt.value
                            ? getVerdictBadgeClass(opt.value)
                            : 'border-line bg-surface text-muted hover:bg-surface-hover',
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <textarea
                    rows={2}
                    value={reviewNoteDraft}
                    onChange={(event) => setReviewNoteDraft(event.target.value)}
                    placeholder="Ghi chú kiểm tra (vd: tách thiếu điểm dừng giữa, nhầm category...)"
                    className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-body text-ink outline-none focus-visible:border-brand-border"
                  />

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-body text-brand">{reviewMessage ?? ''}</span>
                    <button
                      type="submit"
                      disabled={reviewSaving}
                      className="min-h-11 rounded-xl bg-brand px-4 text-body font-semibold text-white transition hover:bg-brand-hover disabled:opacity-60"
                    >
                      {reviewSaving ? 'Đang lưu...' : 'Lưu đánh giá'}
                    </button>
                  </div>
                </form>

                <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                  <div>
                    <h3 className="mb-1 text-body font-semibold text-muted">
                      Raw Response từ Agent
                    </h3>
                    <pre className="max-h-72 overflow-auto rounded-xl border border-line bg-surface-muted p-3 text-body leading-relaxed text-brand">
                      {formatPrettyRawResponse(selectedLog.raw_llm_response)}
                    </pre>
                  </div>

                  <div>
                    <h3 className="mb-1 text-body font-semibold text-muted">
                      Parsed Intent sau chuẩn hóa
                    </h3>
                    <pre className="max-h-72 overflow-auto rounded-xl border border-line bg-surface-muted p-3 text-body leading-relaxed text-brand">
                      {formatJsonBlock(selectedLog.parsed_intent)}
                    </pre>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                  <div>
                    <h3 className="mb-1 text-body font-semibold text-muted">
                      Điểm đã phân giải PostGIS ({selectedLog.resolved_stops.length})
                    </h3>
                    <pre className="max-h-56 overflow-auto rounded-xl border border-line bg-surface-muted p-3 text-body leading-relaxed text-ink">
                      {formatJsonBlock(selectedLog.resolved_stops)}
                    </pre>
                  </div>

                  <div>
                    <h3 className="mb-1 text-body font-semibold text-muted">
                      Điểm chưa phân giải ({selectedLog.unresolved_stops.length})
                    </h3>
                    <pre className="max-h-56 overflow-auto rounded-xl border border-line bg-surface-muted p-3 text-body leading-relaxed text-warning">
                      {formatJsonBlock(selectedLog.unresolved_stops)}
                    </pre>
                  </div>
                </div>

                <div>
                  <h3 className="mb-1 text-body font-semibold text-muted">
                    Lịch sử các lần gọi Provider ({selectedLog.attempts.length})
                  </h3>
                  <pre className="max-h-52 overflow-auto rounded-xl border border-line bg-surface-muted p-3 text-body leading-relaxed text-muted">
                    {formatJsonBlock(selectedLog.attempts)}
                  </pre>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
