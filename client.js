/**
 * dsh-quota-monitor — Client half.
 *
 * Renders the account allowance of the configured providers as a compact pill
 * in the composer dock, next to the model selector. Clicking the pill opens a
 * small panel with the full numbers.
 *
 * The Client never holds a credential: it reads the aggregate snapshot the
 * Host publishes and renders what a dashboard shows. Visible copy goes through
 * the locale service with an inline dictionary as the fallback, so the panel
 * still reads correctly in a composition without it.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-quota-monitor',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useRef, useState } = React;
    const h = React.createElement;

    const ROUTE_PREFIX = '/dsh-quota-monitor';
    const NS = 'dsh.quotaMonitor';

    const zh = {
      'pill.label': '账户额度',
      'panel.title': '账户额度',
      'refresh': '刷新',
      'noProviders': '尚未配置 provider',
      'queryFailed': '查询失败：{reason}',
      'unavailable': '无法查询',
      'windowReset': '{period} · {minutes} 分钟后重置',
      'loading': '加载中…',
      'currentModel': '当前模型 {model}',
      'config': '配置',
      'config.title': '显示哪些厂商',
      'config.hint': '取消勾选即不展示该厂商的额度。',
      'autoDetect': '自动识别',
      'autoDetect.hint': '只展示已配置凭据的厂商，新增凭据后自动出现。',
      'configured': '已配置',
      'notConfigured': '未配置',
      'kind.percent': '套餐额度',
      'kind.balance': '账户余额',
      'save': '保存',
      'cancel': '取消',
      'saved': '已保存',
      // The Host answers with its own adapter labels; these are the names the
      // panel shows instead, so a Chinese UI reads 智谱 rather than "Zhipu".
      'provider.minimax-coding-plan': 'MiniMax',
      'provider.minimax-coding-plan-global': 'MiniMax',
      'provider.xiaomi-balance': 'MiMo',
      'provider.deepseek-account': 'DeepSeek',
      'provider.deepseek-balance': 'DeepSeek',
      'provider.openrouter-balance': 'OpenRouter',
      'provider.moonshot-balance': 'Moonshot',
      'provider.zhipu-balance': '智谱',
      'provider.zhipu-coding-plan': '智谱编码套餐',
    };

    const en = {
      'pill.label': 'Account allowance',
      'panel.title': 'Account allowance',
      'refresh': 'Refresh',
      'noProviders': 'No provider configured',
      'queryFailed': 'Query failed: {reason}',
      'unavailable': 'Unavailable',
      'windowReset': '{period} · resets in {minutes} min',
      'loading': 'Loading…',
      'currentModel': 'Current model {model}',
      'config': 'Settings',
      'config.title': 'Which providers to show',
      'config.hint': 'Untick a provider to hide its allowance.',
      'autoDetect': 'Auto-detect',
      'autoDetect.hint': 'Show only providers whose credentials are configured; new keys appear on their own.',
      'configured': 'configured',
      'notConfigured': 'not configured',
      'kind.percent': 'plan quota',
      'kind.balance': 'account balance',
      'save': 'Save',
      'cancel': 'Cancel',
      'saved': 'Saved',
      'provider.minimax-coding-plan': 'MiniMax',
      'provider.minimax-coding-plan-global': 'MiniMax',
      'provider.xiaomi-balance': 'MiMo',
      'provider.deepseek-account': 'DeepSeek',
      'provider.deepseek-balance': 'DeepSeek',
      'provider.openrouter-balance': 'OpenRouter',
      'provider.moonshot-balance': 'Moonshot',
      'provider.zhipu-balance': 'Zhipu',
      'provider.zhipu-coding-plan': 'Zhipu coding plan',
    };

    /** Bound dictionary, set by `apply` when the locale service is mounted. */
    let boundT = null;

    /**
     * Translate one key, falling back to the inline dictionaries by browser
     * language so the panel degrades to readable copy without the service.
     *
     * @param {string} key
     * @param {Record<string, unknown>} [params]
     * @returns {string}
     */
    function t(key, params) {
      if (boundT) {
        try {
          return boundT(key, params);
        } catch {
          /* fall through to the inline dictionary */
        }
      }
      const lang =
        typeof navigator !== 'undefined' && navigator.language
          ? navigator.language.toLowerCase()
          : 'zh';
      const dict = lang.startsWith('zh') ? zh : en;
      let text = dict[key] ?? zh[key] ?? key;
      if (params) {
        for (const [name, value] of Object.entries(params)) {
          text = text.split(`{${name}}`).join(String(value));
        }
      }
      return text;
    }

    /**
     * Fetch the current snapshot from the Host.
     *
     * @param {boolean} force
     * @returns {Promise<any>}
     */
    async function fetchSnapshot(force) {
      const url = `${ROUTE_PREFIX}/quota${force ? '?refresh=1' : ''}`;
      const response = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json();
      if (!body?.ok) throw new Error(body?.error ?? 'error');
      return body.data;
    }

    /**
     * Fetch the provider catalog: every adapter the plugin ships, whether a
     * credential for it exists, and what the user currently has selected.
     *
     * @returns {Promise<any>}
     */
    async function fetchCatalog() {
      const response = await fetch(`${ROUTE_PREFIX}/providers`, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json();
      if (!body?.ok) throw new Error(body?.error ?? 'error');
      return body.data;
    }

    /**
     * Store the user's selection.
     *
     * @param {{ autoDetect: boolean, enabled: string[] }} state
     * @returns {Promise<any>}
     */
    async function saveSelection(state) {
      const response = await fetch(`${ROUTE_PREFIX}/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(state),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json();
      if (!body?.ok) throw new Error(body?.error ?? 'error');
      return body.data;
    }

    /**
     * The big value for one provider: a percent or a money amount.
     *
     * @param {any} entry
     * @returns {string}
     */
    function formatValue(entry) {
      if (!entry) return '—';
      if (entry.kind === 'percent') {
        const value = Math.round((Number(entry.remaining) || 0) * 10) / 10;
        return `${value}%`;
      }
      if (entry.kind === 'balance') {
        const amount = Number(entry.amount);
        return `${entry.currency ?? ''}${Number.isFinite(amount) ? amount.toFixed(2) : '—'}`;
      }
      return '—';
    }

    /**
     * The name to show for one provider row.
     *
     * The Host answers with the adapter's own label, which is written in
     * English; the dictionary carries the localized name for the adapters that
     * have one. A key the dictionary does not know falls back to the Host's
     * label rather than showing the key itself.
     *
     * @param {any} entry
     * @returns {string}
     */
    function providerLabel(entry) {
      const id = String(entry?.provider ?? '');
      if (id) {
        const key = `provider.${id}`;
        const text = t(key);
        if (text && text !== key) return text;
      }
      return entry?.label ?? id;
    }

    /**
     * The caption under a provider's value: the window a percent covers, the
     * wallet breakdown a balance carries, or the reason it is unavailable.
     *
     * @param {any} entry
     * @returns {string}
     */
    function caption(entry) {
      if (!entry) return '';
      if (entry.kind === 'percent') {
        const ms = Number(entry.resetsInMs);
        // An absent window is not "1 minute away": show the period alone
        // rather than a reset time the Host never reported.
        if (!Number.isFinite(ms) || ms <= 0) return entry.period ?? '';
        const minutes = Math.max(1, Math.round(ms / 60000));
        return t('windowReset', { period: entry.period ?? '', minutes });
      }
      if (entry.kind === 'balance') return entry.detail ?? '';
      return `${t('unavailable')}: ${entry.reason ?? ''}`;
    }

    /**
     * The extra line a percent entry adds: weekly context the Host reports.
     *
     * @param {any} entry
     * @returns {string}
     */
    function subLine(entry) {
      return entry?.kind === 'percent' ? entry.detail ?? '' : '';
    }

    /**
     * Headroom class for one provider, driving its dot, value tint, and bar.
     *
     * @param {any} entry
     * @returns {'danger' | 'warn' | 'ok' | 'muted'}
     */
    function toneOf(entry) {
      if (!entry) return 'muted';
      if (entry.kind === 'percent') {
        const remaining = Number(entry.remaining) || 0;
        return remaining <= 20 ? 'danger' : remaining <= 50 ? 'warn' : 'ok';
      }
      if (entry.kind !== 'balance') return 'muted';
      // The dot is the at-a-glance signal: an empty wallet must not read as
      // healthy green. Unreadable amounts stay neutral instead of alarming.
      const amount = Number(entry.amount);
      if (!Number.isFinite(amount)) return 'muted';
      return amount <= 0 ? 'danger' : 'ok';
    }

    /**
     * The theme token for one headroom class.
     *
     * @param {'danger' | 'warn' | 'ok' | 'muted'} tone
     * @returns {string}
     */
    function colorOf(tone) {
      if (tone === 'danger') return 'var(--dsw-alias-state-error-primary, #d13438)';
      if (tone === 'warn') return 'var(--dsw-alias-state-warn-primary, #c47f17)';
      if (tone === 'ok') return 'var(--dsw-alias-state-success-primary, #2ea043)';
      return 'var(--dsw-alias-label-tertiary, rgba(127, 127, 127, 0.6))';
    }

    /**
     * The model-directory service, resolved lazily. Plugin activation order is
     * not guaranteed: reading it once at `apply` time can run before
     * `ui-model-selection` registers it, and a single failed read would leave
     * the current model unknown forever. The pill re-resolves on every poll.
     */
    let hostCtx = null;
    let modelDirectories = null;

    /**
     * Resolve the service through the captured context, caching success only.
     *
     * @returns {any} the service, or null while it is not yet registered
     */
    function resolveModelDirectories() {
      if (modelDirectories) return modelDirectories;
      if (!hostCtx) return null;
      // `ctx.get` is the sanctioned lookup; the property read is a fallback
      // for contexts that only expose injected services as properties. Both
      // are guarded: an undeclared property read throws on a Cordis proxy.
      try {
        if (typeof hostCtx.get === 'function') {
          modelDirectories = hostCtx.get('modelDirectories') ?? null;
        }
      } catch {
        /* not registered yet; retried on the next poll */
      }
      if (!modelDirectories) {
        try {
          modelDirectories = hostCtx.modelDirectories ?? null;
        } catch {
          /* not injected; retried on the next poll */
        }
      }
      return modelDirectories;
    }

    /**
     * Read the session's current model selection, or null while unknown.
     * Every failure mode (no service yet, session scope not bound, catalog not
     * folded) throws or returns nothing; callers simply retry on the next poll.
     *
     * @param {string} sessionId
     * @returns {{provider: string, model: string} | null}
     */
    function readCurrentModel(sessionId) {
      const dirs = resolveModelDirectories();
      if (!dirs || !sessionId) return null;
      try {
        const current = dirs.directoryFor(sessionId).store.getSnapshot()?.current;
        if (current?.provider && current?.model) {
          return { provider: String(current.provider), model: String(current.model) };
        }
      } catch {
        /* session not bound yet; the next poll retries */
      }
      return null;
    }

    /**
     * Which quota adapter speaks for one model-provider route. The model
     * selection names routes (`minimax-cn`, `xiaomi`, `deepseek-official`),
     * the snapshot names adapters (`minimax-coding-plan`, `xiaomi-balance`),
     * so each family matches on its own aliases.
     */
    const PROVIDER_FAMILIES = [
      ['minimax', ['minimax']],
      ['xiaomi', ['xiaomi', 'mimo']],
      ['deepseek', ['deepseek']],
      ['openrouter', ['openrouter']],
      ['moonshot', ['moonshot', 'kimi']],
      ['zhipu', ['zhipu', 'bigmodel', 'zai', 'glm']],
    ];

    /**
     * Move the entry that speaks for the current model's provider to the front,
     * so the pill headline and the panel lead with that provider's allowance.
     *
     * @param {any[]} entries
     * @param {string} [currentProvider] provider route id of the current model
     * @returns {any[]}
     */
    function prioritize(entries, currentProvider) {
      if (!currentProvider || entries.length < 2) return entries;
      const key = currentProvider.toLowerCase();
      const family = PROVIDER_FAMILIES.find(([, aliases]) =>
        aliases.some((alias) => key.includes(alias)),
      );
      // A route may name one adapter exactly (`zhipu-coding-plan`), be a
      // prefix of it (`zhipu`), or merely share the family (`zai` → the
      // zhipu-* adapters). A bare family route cannot say which of the
      // family's rows matters — plan or balance — so config order decides,
      // with one exception: a row that carries no number never leads, because
      // the pill headline would then read "—" instead of the allowance.
      const idOf = (entry) => String(entry.provider ?? '').toLowerCase();
      const usable = (entry) => entry.kind !== 'unavailable';
      const candidates = [
        entries.filter((entry) => idOf(entry) === key),
        entries.filter((entry) => idOf(entry).startsWith(key)),
        family ? entries.filter((entry) => idOf(entry).startsWith(family[0])) : [],
        entries.filter((entry) => idOf(entry).includes(key)),
      ];
      const hit =
        candidates
          .map((group) => group.find(usable) ?? group[0])
          .find((entry) => entry !== undefined);
      return hit ? [hit, ...entries.filter((entry) => entry !== hit)] : entries;
    }

    /**
     * The pill: a compact percentage or amount, expandable into a panel.
     *
     * @param {any} props
     */
    function QuotaPill(props) {
      const [snapshot, setSnapshot] = useState(null);
      const [open, setOpen] = useState(false);
      const [error, setError] = useState('');
      const [currentModel, setCurrentModel] = useState(null);
      // The configuration page: the catalog of every provider the plugin
      // ships, and the draft the user is editing.
      const [catalog, setCatalog] = useState(null);
      const [editing, setEditing] = useState(false);
      const [draft, setDraft] = useState(null);
      const [saving, setSaving] = useState(false);
      const rootRef = useRef(null);
      const timerRef = useRef(null);

      const load = useCallback(async (force) => {
        try {
          const data = await fetchSnapshot(force);
          setSnapshot(data);
          setError('');
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }, []);

      /**
       * Open the configuration page: fetch the catalog and seed the draft
       * with what the user currently has.
       */
      const openConfig = useCallback(async () => {
        try {
          const data = await fetchCatalog();
          setCatalog(data);
          setDraft({
            autoDetect: data.autoDetect !== false,
            enabled: new Set(data.enabled ?? []),
            hidden: new Set(data.hidden ?? []),
          });
          setEditing(true);
          setError('');
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }, []);

      /**
       * Store the draft and go back to the numbers.
       */
      const saveConfig = useCallback(async () => {
        if (!draft) return;
        setSaving(true);
        try {
          await saveSelection({
            autoDetect: draft.autoDetect,
            enabled: [...draft.enabled],
            hidden: [...draft.hidden],
          });
          setEditing(false);
          setDraft(null);
          await load(true);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setSaving(false);
        }
      }, [draft, load]);

      // The session's current model decides which provider leads the pill.
      // Poll instead of trusting one read: the service registers late, the
      // session scope binds late, and the catalog folds late — any of which
      // makes an immediate read empty. 1.5s of in-memory snapshot reads costs
      // nothing and a store subscription (when present) makes switches instant.
      useEffect(() => {
        const sessionId = props.sessionId;
        if (!sessionId) {
          setCurrentModel(null);
          return undefined;
        }
        let stopped = false;
        let unsubscribe;
        const read = () => {
          if (stopped) return;
          const found = readCurrentModel(sessionId);
          setCurrentModel((previous) => {
            if (found === null) return previous; // keep last known; never flicker to unknown
            if (previous && previous.provider === found.provider && previous.model === found.model) {
              return previous;
            }
            return found;
          });
          if (!unsubscribe) {
            try {
              const store = resolveModelDirectories()?.directoryFor(sessionId)?.store;
              if (store && typeof store.subscribe === 'function') {
                const result = store.subscribe(read);
                if (typeof result === 'function') unsubscribe = result;
              }
            } catch {
              /* polling covers it */
            }
          }
        };
        read();
        const poll = setInterval(read, 1500);
        return () => {
          stopped = true;
          clearInterval(poll);
          if (typeof unsubscribe === 'function') unsubscribe();
        };
      }, [props.sessionId]);

      useEffect(() => {
        load(false);
        const seconds = snapshot?.refreshSeconds ?? 60;
        timerRef.current = setInterval(() => load(false), Math.max(15, seconds) * 1000);
        return () => {
          if (timerRef.current) clearInterval(timerRef.current);
        };
        // The interval follows the period the Host states.
      }, [load, snapshot?.refreshSeconds]);

      useEffect(() => {
        if (!open) return undefined;
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false);
        };
        const onClick = (event) => {
          if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
        };
        document.addEventListener('keydown', onKey);
        document.addEventListener('mousedown', onClick);
        return () => {
          document.removeEventListener('keydown', onKey);
          document.removeEventListener('mousedown', onClick);
        };
      }, [open]);

      // Lead with the current model's provider: the pill headline and the
      // panel's first row both follow this order.
      const entries = prioritize(snapshot?.providers ?? [], currentModel?.provider);
      const primary = entries[0];
      const headline = !primary
        ? error
          ? t('unavailable')
          : t('pill.label')
        : formatValue(primary);

      const tone = toneOf(primary);

      const containerStyle = { position: 'relative', display: 'inline-flex', alignItems: 'center' };

      // Theme tokens carry both modes: `--dsw-alias-card-fill` is neutral-50 in
      // light and neutral-850 in dark, `label-primary` flips with it. The
      // system `Canvas`/`CanvasText` fallbacks follow the UA color scheme, so a
      // missing token still renders legibly instead of white-on-white.
      const buttonStyle = {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        height: '28px',
        padding: '0 10px',
        borderRadius: '999px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.3))',
        background: 'var(--dsw-alias-card-fill, Canvas)',
        color: 'var(--dsw-alias-label-primary, CanvasText)',
        font: 'inherit',
        fontSize: '12px',
        lineHeight: 1,
        cursor: 'pointer',
      };

      const dotStyle = {
        width: '7px',
        height: '7px',
        borderRadius: '50%',
        background: colorOf(tone),
        flex: '0 0 auto',
      };

      const panelStyle = {
        position: 'absolute',
        bottom: 'calc(100% + 8px)',
        left: '0',
        minWidth: '292px',
        maxWidth: '344px',
        // Every provider can be ticked on, and nine rows of plan quotas and
        // wallets are taller than the space above the composer. Cap the panel
        // to the viewport and let the rows scroll under a sticky header.
        maxHeight: 'min(64vh, 520px)',
        borderRadius: '12px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.3))',
        background: 'var(--dsw-alias-card-fill, Canvas)',
        color: 'var(--dsw-alias-label-primary, CanvasText)',
        boxShadow: '0 12px 32px rgba(0, 0, 0, 0.18)',
        fontSize: '12px',
        zIndex: 40,
        overflowY: 'auto',
        overflowX: 'hidden',
      };

      const headerStyle = {
        position: 'sticky',
        top: 0,
        zIndex: 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        padding: '10px 14px 9px',
        background: 'var(--dsw-alias-card-fill, Canvas)',
        borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.2))',
      };

      const titleStyle = { fontWeight: 600, fontSize: '13px' };

      const modelLineStyle = {
        marginTop: '2px',
        fontSize: '11px',
        lineHeight: 1.4,
        color: 'var(--dsw-alias-label-secondary, CanvasText)',
        fontVariantNumeric: 'tabular-nums',
      };

      const refreshStyle = {
        font: 'inherit',
        fontSize: '11px',
        lineHeight: 1,
        padding: '5px 10px',
        borderRadius: '7px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.3))',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary, CanvasText)',
        cursor: 'pointer',
      };

      const headerActionsStyle = {
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
      };

      const editorStyle = { padding: '12px 14px 14px' };

      const switchRowStyle = {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        cursor: 'pointer',
      };

      const hintStyle = {
        marginTop: '4px',
        fontSize: '11px',
        lineHeight: 1.5,
        color: 'var(--dsw-alias-label-secondary, CanvasText)',
      };

      const listStyle = {
        marginTop: '10px',
        display: 'flex',
        flexDirection: 'column',
        gap: '2px',
      };

      const checkRowStyle = {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        padding: '5px 4px',
        borderRadius: '7px',
        cursor: 'pointer',
      };

      const checkNameStyle = { fontSize: '12px', flex: '1 1 auto' };

      const checkTagStyle = {
        fontSize: '10.5px',
        color: 'var(--dsw-alias-label-tertiary, CanvasText)',
        whiteSpace: 'nowrap',
      };

      const actionsStyle = {
        marginTop: '12px',
        display: 'flex',
        gap: '8px',
        justifyContent: 'flex-end',
      };

      const emptyStyle = {
        padding: '14px',
        color: 'var(--dsw-alias-label-secondary, CanvasText)',
      };

      const sectionStyle = {
        padding: '10px 14px',
        borderTop: '1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.16))',
      };

      const headRowStyle = {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
      };

      const nameStyle = {
        display: 'flex',
        alignItems: 'center',
        gap: '7px',
        fontWeight: 500,
        fontSize: '12.5px',
      };

      const valueStyle = (entry) => ({
        fontWeight: 600,
        fontSize: '14px',
        fontVariantNumeric: 'tabular-nums',
        color:
          entry.kind === 'percent'
            ? colorOf(toneOf(entry))
            : entry.kind === 'balance'
              ? 'var(--dsw-alias-label-primary, CanvasText)'
              : 'var(--dsw-alias-label-tertiary, CanvasText)',
      });

      const barTrackStyle = {
        height: '4px',
        borderRadius: '2px',
        marginTop: '8px',
        background: 'var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.22))',
        overflow: 'hidden',
      };

      const captionStyle = {
        marginTop: '5px',
        fontSize: '11.5px',
        lineHeight: 1.5,
        color: 'var(--dsw-alias-label-secondary, CanvasText)',
      };

      const subStyle = {
        marginTop: '2px',
        fontSize: '11px',
        lineHeight: 1.5,
        color: 'var(--dsw-alias-label-tertiary, CanvasText)',
      };

      return h(
        'span',
        { ref: rootRef, style: containerStyle },
        h(
          'button',
          {
            type: 'button',
            style: buttonStyle,
            title: [
              ...(currentModel ? [t('currentModel', { model: currentModel.model })] : []),
              ...entries.map((entry) => {
                const parts = [caption(entry), subLine(entry)].filter(Boolean);
                return `${providerLabel(entry)}: ${parts.join(' · ')}`;
              }),
            ].join('\n'),
            'aria-expanded': open,
            onClick: () => {
              setOpen((value) => !value);
              if (!open) load(false);
            },
          },
          h('span', { style: dotStyle, 'aria-hidden': true }),
          h('span', null, headline),
        ),
        open
          ? h(
              'div',
              { style: panelStyle, role: 'dialog', 'aria-label': t('panel.title') },
              h(
                'div',
                { style: headerStyle },
                h(
                  'div',
                  null,
                  h('div', { style: titleStyle }, t('panel.title')),
                  currentModel
                    ? h(
                        'div',
                        { style: modelLineStyle },
                        t('currentModel', { model: currentModel.model }),
                      )
                    : null,
                ),
                h(
                  'div',
                  { style: headerActionsStyle },
                  h(
                    'button',
                    {
                      type: 'button',
                      style: refreshStyle,
                      onClick: () => {
                        if (editing) {
                          setEditing(false);
                          setDraft(null);
                          return;
                        }
                        openConfig();
                      },
                    },
                    editing ? t('cancel') : t('config'),
                  ),
                  h(
                    'button',
                    { type: 'button', style: refreshStyle, onClick: () => load(true) },
                    t('refresh'),
                  ),
                ),
              ),
              editing
                ? h(
                    'div',
                    { style: editorStyle },
                    h(
                      'label',
                      { style: switchRowStyle },
                      h('input', {
                        type: 'checkbox',
                        checked: draft?.autoDetect ?? true,
                        onChange: (event) =>
                          setDraft((previous) =>
                            previous
                              ? { ...previous, autoDetect: event.target.checked }
                              : previous,
                          ),
                      }),
                      h('span', { style: { fontSize: '12px' } }, t('autoDetect')),
                    ),
                    h('div', { style: hintStyle }, t('autoDetect.hint')),
                    h('div', { style: hintStyle }, t('config.hint')),
                    h(
                      'div',
                      { style: listStyle },
                      (catalog?.adapters ?? []).map((adapter) => {
                        const auto = draft?.autoDetect !== false;
                        // In automatic mode the tick follows what the machine
                        // can answer for, and unticking hides that provider.
                        // In manual mode an empty selection means "all", the
                        // same rule the Host applies.
                        const shown = auto
                          ? adapter.detected && !draft?.hidden?.has(adapter.id)
                          : (draft?.enabled?.size ?? 0) === 0 ||
                            draft?.enabled?.has(adapter.id);
                        const locked = auto && !adapter.detected;
                        return h(
                          'label',
                          { key: adapter.id, style: checkRowStyle },
                          h('input', {
                            type: 'checkbox',
                            checked: Boolean(shown),
                            disabled: locked,
                            onChange: (event) =>
                              setDraft((previous) => {
                                if (!previous) return previous;
                                if (previous.autoDetect !== false) {
                                  const hidden = new Set(previous.hidden ?? []);
                                  if (event.target.checked) hidden.delete(adapter.id);
                                  else hidden.add(adapter.id);
                                  return { ...previous, hidden };
                                }
                                const enabled = new Set(previous.enabled ?? []);
                                // An empty manual selection means "all", so the
                                // first untick has to spell the list out.
                                if (enabled.size === 0) {
                                  for (const other of catalog?.adapters ?? []) {
                                    enabled.add(other.id);
                                  }
                                }
                                if (event.target.checked) enabled.add(adapter.id);
                                else enabled.delete(adapter.id);
                                return { ...previous, enabled };
                              }),
                          }),
                          h('span', { style: checkNameStyle }, adapter.label),
                          h(
                            'span',
                            { style: checkTagStyle },
                            `${t(`kind.${adapter.kind}`)} · ${
                              adapter.detected ? t('configured') : t('notConfigured')
                            }`,
                          ),
                        );
                      }),
                    ),
                    h(
                      'div',
                      { style: actionsStyle },
                      h(
                        'button',
                        {
                          type: 'button',
                          style: refreshStyle,
                          disabled: saving,
                          onClick: () => saveConfig(),
                        },
                        saving ? t('loading') : t('save'),
                      ),
                    ),
                  )
                : entries.length === 0
                ? h(
                    'div',
                    { style: emptyStyle },
                    error
                      ? t('queryFailed', { reason: error })
                      : snapshot
                        ? t('noProviders')
                        : t('loading'),
                  )
                : entries.map((entry, index) => {
                    const rowTone = toneOf(entry);
                    const captionText = caption(entry);
                    const subText = subLine(entry);
                    const percent = entry.kind === 'percent';
                    const width = Math.max(0, Math.min(100, Number(entry.remaining) || 0));
                    return h(
                      'div',
                      {
                        key: entry.provider ?? entry.label,
                        style: index === 0 ? { ...sectionStyle, borderTop: 'none' } : sectionStyle,
                      },
                      h(
                        'div',
                        { style: headRowStyle },
                        h(
                          'span',
                          { style: nameStyle },
                          h('span', {
                            style: {
                              width: '7px',
                              height: '7px',
                              borderRadius: '50%',
                              background: colorOf(rowTone),
                              flex: '0 0 auto',
                            },
                            'aria-hidden': true,
                          }),
                          providerLabel(entry),
                        ),
                        h('span', { style: valueStyle(entry) }, formatValue(entry)),
                      ),
                      percent
                        ? h(
                            'div',
                            { style: barTrackStyle, 'aria-hidden': true },
                            h('div', {
                              style: {
                                height: '100%',
                                width: `${width}%`,
                                background: colorOf(rowTone),
                                borderRadius: '2px',
                                transition: 'width 320ms ease',
                              },
                            }),
                          )
                        : null,
                      captionText
                        ? h('div', { style: captionStyle }, captionText)
                        : null,
                      subText ? h('div', { style: subStyle }, subText) : null,
                    );
                  }),
            )
          : null,
      );
    }

    return {
      // `locale` is declared because `apply` reads `ctx.locale`; a Cordis context
      // throws on an undeclared service read, and optional chaining cannot catch
      // that — the property access itself is what throws.
      inject: ['slots', 'locale'],
      apply(ctx) {
        try {
          if (typeof ctx.locale.register === 'function') {
            ctx.effect(
              () => ctx.locale.register(NS, { zh, en }),
              'dsh-quota-monitor: dictionaries',
            );
          }
          if (typeof ctx.locale.bind === 'function') {
            boundT = ctx.locale.bind(NS);
          }
        } catch {
          boundT = null;
        }
        // Capture the context so the pill can resolve the model-directory
        // service lazily: activation order is not guaranteed, and one read at
        // apply time can precede that service's registration.
        hostCtx = ctx;
        resolveModelDirectories();
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.composer.dock',
              id: 'dsh-quota-monitor.pill',
              order: 2,
              locale: NS,
              label: () => t('pill.label'),
            },
            QuotaPill,
          ),
        );
      },
    };
  },
});
