import {createCourseReview} from './course-review.jsx'
// Adapted from the 2.4.10 task pane. The host wrapper, tabs and CSS are shared with the study pages.
import {createWorkUI} from './work-ui.jsx'
export function createTasks(React,Water,icon){
    const h = React.createElement;
    const useState = React.useState;
    const useEffect = React.useEffect;
    const useRef = React.useRef;
    const useMemo = React.useMemo;
    const VERSION = __VERSION__;
    const ROUTE_BASE = '/api/chaoxing/v3/tasks';
    const POLL_MS = 2500;
    const HIDDEN_POLL_MS = 8000;
    const MAX_BACKOFF_MS = 20000;
    const MAX_LINES = 240;
    const COURSE_KEY = 'chaoxing.course';
    const MODE_KEY = 'chaoxing.mode';

    /* ---------------- 面板服务 API ---------------- */

    function nowMs() {
      try {
        if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') return performance.now();
      } catch (e) { /* ignore */ }
      return Date.now();
    }

    // The transport may ignore abort or stop after headers. Bound the whole
    // read, and never treat an HTML login page or a partial reply as success.
    async function apiFetch(path,init,ms) {
      const ctl=new AbortController();
      let timer;
      const deadline=new Promise((_,reject)=>{
        timer=setTimeout(()=>{
          reject(new Error('请求超时（'+(ms/1000)+' 秒）'));
          ctl.abort();
        },ms);
      });
      async function read(){
        const transport=globalThis.__DSH_TRANSPORT__;
        const send=transport?.fetch?.bind(transport)||fetch;
        const r=await send(ROUTE_BASE+path,{...init,cache:'no-store',credentials:'same-origin',signal:ctl.signal});
        if(!r.ok)throw new Error('HTTP '+r.status);
        const j=await r.json().catch(()=>null);
        if(typeof j?.ok!=='boolean')throw new Error('宿主未返回有效结果');
        return j;
      }
      try { return await Promise.race([read(),deadline]); }
      finally { clearTimeout(timer); }
    }
    async function getSnapshot(mode) {
      const j = await apiFetch('/snapshot?mode=' + encodeURIComponent(mode || ''), null, 6000);
      if(!j.ok||j.state?.ok===false||typeof j.state?.running!=='boolean'||
        typeof j.text!=='string'||!Array.isArray(j.state.jobs))throw new Error('任务状态不完整，请重新连接');
      return j;
    }

    async function postAction(action, body) {
      return apiFetch('/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ action: action }, body || {})),
      }, 90000);
    }

    /* ---------------- 文案与格式化 ---------------- */

    const PHASES = {
      idle: '空闲',
      'starting-browser': '启动浏览器',
      'waiting-login': '等待登录',
      discovering: '扫描课程',
      working: '自动刷课',
      done: '已完成',
      error: '出错',
      need_captcha: '等待人工验证',
      stopping: '正在停止',
      stopped: '已停止',
    };

    const CTA = [
      { key: 'start', label: '开始', cls: 'start' },
      { key: 'stop', label: '停止', cls: 'stop' },
    ];

    // 主操作：直接动任务队列
    const CORE = [
      { key: 'scan', label: '扫描', needsCourse: true },
      { key: 'run', label: '刷课', needsCourse: true },
      { key: 'works', label: '作业', needsCourse: true },
    ];

    // 辅助操作：准备与查看
    const AUX = [
      { key: 'login', label: '登录' },
      { key: 'check', label: '检查' },
      { key: 'refresh', label: '刷新' },
    ];

    const ALL_ACTIONS = CTA.concat(CORE).concat(AUX);
    const NEEDS_COURSE = ['scan', 'run', 'works'];
    const ACTION_LABELS = {};
    ALL_ACTIONS.forEach((a) => { ACTION_LABELS[a.key] = a.label; });
    ACTION_LABELS.focus = '确定';
    ACTION_LABELS.web = '网页版';
    ACTION_LABELS['work-approve']='审核并提交作业';
    ACTION_LABELS['video-rate']='视频倍速';
    ACTION_LABELS['image-vision']='宿主识图';
    ACTION_LABELS['work-policy']='设置作业提交方式';
    ACTION_LABELS['pydeps-install'] = '安装OCR依赖';

    function labelOf(key) {
      return ACTION_LABELS[key] || key;
    }

    function fmtClock(sec) {
      const s = Math.max(0, Math.floor(sec || 0));
      const hh = Math.floor(s / 3600);
      const mm = Math.floor((s % 3600) / 60);
      const ss = s % 60;
      const pad = (n) => (n < 10 ? '0' + n : '' + n);
      return (hh ? hh + ':' : '') + pad(mm) + ':' + pad(ss);
    }

    function fmtTime(ts) {
      try {
        const d = new Date(ts);
        const pad = (n) => (n < 10 ? '0' + n : '' + n);
        return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
      } catch (e) { return ''; }
    }

    /** 解析网页版运行时长 */
    function parseElapsed(text) {
      const line = String(text || '').split('\n').map((x) => x.trim()).filter(Boolean)[0] || '';
      if (!line) return null;
      let m = /已运行\s*(\d{1,3}(?::\d{1,2}){1,2})/.exec(line);
      if (!m) return null;
      const parts = m[1].split(':').map((x) => parseInt(x, 10));
      if (parts.some((n) => !isFinite(n))) return null;
      let s = 0;
      for (let i = 0; i < parts.length; i += 1) s = s * 60 + parts[i];
      return s;
    }

    function loadCourse() {
      try { return localStorage.getItem(COURSE_KEY) || ''; } catch (e) { return ''; }
    }

    function saveCourse(v) {
      try { localStorage.setItem(COURSE_KEY, v); } catch (e) { /* ignore */ }
    }

    function saveMode(v) {
      try { if (v) localStorage.setItem(MODE_KEY, v); } catch (e) { /* ignore */ }
    }

    function lineClass(line) {
      if (/待核对|未确认|未核实|未提交|等待人工验证|提交失败/.test(line)) return 'cx-line cx-line-warn';
      if (/^▸/.test(line)) return 'cx-line cx-line-head';
      if (/已完成|已登录|已继续|已锁定|本轮完成|成功/.test(line)) return 'cx-line cx-line-ok';
      if (/失败|出错|错误|异常|超时|未登录|找不到|未连接|不可用|拒绝/.test(line)) return 'cx-line cx-line-warn';
      if (/^\s{2,}[·-]/.test(line)) return 'cx-line cx-line-dim';
      return 'cx-line';
    }

    /** 只比较业务字段：/state 的 at 每次都变，不能因此触发整块重渲染 */
    function sameState(a, b) {
      if (a === b) return true;
      if (!a || !b) return false;
      try {
        const ca = Object.assign({}, a);
        const cb = Object.assign({}, b);
        delete ca.at;
        delete cb.at;
        return JSON.stringify(ca) === JSON.stringify(cb);
      } catch (e) {
        return false;
      }
    }

    /* ---------------- 组件 ---------------- */

    class PanelBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }
      static getDerivedStateFromError(error) {
        return { error: error };
      }
      render() {
        if (this.state.error) {
          return h('div', { className: 'cx-root' },
            h('div', { className: 'cx-empty' },
              h('div', { className: 'cx-e-glyph' }, '⚠'),
              h('div', null, '面板渲染出错'),
              h('div', { className: 'cx-e-tip' }, String((this.state.error && this.state.error.message) || this.state.error || ''))
            )
          );
        }
        return this.props.children;
      }
    }

    function Notice(props) {
      const n = props.notice;
      if (!n) return null;
      return h('div', { className: 'cx-notice' + (n.kind === 'ok' ? ' ok' : n.kind === 'err' ? ' err' : ''), role: 'status' },
        h('span', { className: 'cx-n-text' }, n.text),
        h('button', { type: 'button', className: 'cx-n-x', title: '关闭提示', 'aria-label': '关闭提示', onClick: props.onClose }, '×')
      );
    }

    /** 行动按钮：只有被点的那颗转圈，其余仅变灰；「停止」始终保持可点 */
    function ActionButton(props) {
      const item = props.item;
      const busy = props.pending === item.key;
      const blocked = !!props.pending && !busy && item.key !== 'stop';
      return h('button', {
        type: 'button',
        className: 'cx-btn' + (item.cls ? ' ' + item.cls : ''),
        disabled: busy || blocked || !!props.disabled,
        'aria-busy': busy ? 'true' : 'false',
        title: item.title || item.label,
        onClick: () => props.onAct(item.key),
      },
        busy ? h('span', { className: 'cx-spin', 'aria-hidden': 'true' }) : item.cls ? null : icon(item.key),
        h('span', { className: 'cx-btn-label' }, item.label)
      );
    }

    /** 独立计时的运行时长：只让这一小块每秒重渲染 */
    function Elapsed(props) {
      const [, tick] = useState(0);
      const active = !!props.active;
      useEffect(() => {
        if (!active) return undefined;
        const id = setInterval(() => tick((v) => v + 1), 1000);
        return () => clearInterval(id);
      }, [active]);
      const base = Number(props.base || 0);
      if (!base && !active) return null;
      const sec = base + (active ? Math.max(0, (Date.now() - Number(props.at || Date.now())) / 1000) : 0);
      return h('span', { className: 'cx-clock', title: '已运行时长' }, fmtClock(sec));
    }

    const CourseReview=createCourseReview(React)
    const {WorkPolicy,WorkBanner,WorkResult}=createWorkUI(React,icon,postAction);

    function Panel(props) {
      const shown = useRef(true);
      shown.current = props.visible !== false;
      const [text, setText] = useState('');
      const [state, setState] = useState(null);
      const [live, setLive] = useState(null);        // null=连接中 true=已连接 false=断开
      const [pending, setPending] = useState('');    // 正在执行的动作 key
      const [verifyStop,setVerifyStop] = useState(false);
      const [course, setCourse] = useState(loadCourse);
      const mode = 'web';
      const [notice, setNotice] = useState(null);
      const [at, setAt] = useState(0);
      const [latency, setLatency] = useState(0);
      const [clock, setClock] = useState(null);      // { sec, at }：从进度文本解析的运行时长
      const [bottom, setBottom] = useState(true);
      const [armed,setArmed]=useState(null);
      const attempts=useRef(new Map());
      const workHistory=useRef(null);
      const openVersion=useRef(0);
      const settingsShown=useRef(!!props.settingsVisible);
      settingsShown.current=!!props.settingsVisible;

      const pendingRef = useRef('');
      const actionVersion = useRef(0);
      const epochRef = useRef(0);
      const refreshRef = useRef(null);
      const outRef = useRef(null);
      const stickRef = useRef(true);

      const connected = live === true;
      const phase = (state && state.phase) || 'idle';
      const stats = (state && state.stats) || {};
      const active = connected && !!(state?.running || state?.jobs?.length);
      const stopping = pending==='stop'||(connected&&!!state?.stopping);
      const humanStop = connected&&state?.stopReason==='HUMAN_VERIFICATION';
      const captcha = active&&(phase==='need_captcha'||state?.current?.state==='need_captcha'||state.jobs.some(job=>job?.state==='need_captcha'));
      const workPolicy=state?.workPolicy;
      const workBusy=active||!!workPolicy?.busy||stopping||verifyStop||captcha;
      const workLocked=!connected||workBusy||!!pending||props.paused||!!props.draftBusy;
      const blockStart = !connected||stopping||verifyStop||captcha||!!workPolicy?.busy;
      const reviewNeeded=['partial','pending_receipt','blocked','retryable'].includes(state?.outcome)||['nodesDeferred','modelUnavailable','workListPartial','catalogUnavailable','documentsPending','nodesReview','nodesCardUnverified','quizImageBlocked','discoveryUnverified','worksUnreadable','quizzesUnverified','worksUnconfirmed','worksUnverified','workQuestionsUnverified','quizzesUnconfirmed','videosUnconfirmed','nodesDocUnconfirmed','nodesQuizUnconfirmed','worksFailed','nodesFailed','worksSkipped','quizzesSkipped','skippedLowConfidence'].some(key=>stats[key]>0);
      function taskHeading(){
        if(stopping)return '正在停止';
        if(verifyStop)return '核对停止状态';
        if(!connected)return live===false?'等待重连':'正在连接';
        if(humanStop||captcha)return '等待人工验证';
        if(active&&state.taskKind==='scan')return '扫描课程';
        if(active&&state.taskKind==='works')return '处理作业';
        if(active&&phase==='idle')return '任务进行中';
        if(!active&&phase==='done'&&reviewNeeded)return '结束 · 待核对';
        if(!active&&phase==='idle'&&state.manualRestartRequired)return '已停止';
        return phase==='idle'?'准备就绪':PHASES[phase]||'任务进度';
      }
      const headLabel=taskHeading();
      const resumeInfo=!course.trim()&&!active?state?.resumeInfo:null;
      const caution=connected && state?.runtime?.writable===false?'状态文件或写入实例异常。已暂停，保留原始记录。'
        :connected && state?.persistError ? '停止或队列状态未能保存，请检查磁盘空间和目录权限。'
        :connected && !active && (stats.worksUnconfirmed||stats.quizzesUnconfirmed) ? '未取得明确回执。请先检查学习通的提交记录，避免重复交卷。'
        :connected && !active && stats.worksUnreadable ? '请在原网页检查题图、文字和题号。内容不完整的作业已跳过。'
        :connected && !active && (stats.worksUnverified||stats.quizzesUnverified) ? '请在原网页核对已有答案、题号和空题，再决定是否继续。'
        :connected && !active && stats.discoveryUnverified ? '部分课程的目录或作业列表未读全。保留的范围可点「开始」继续复查。':'';
      const nextMode=resumeInfo?.mode||state?.nextSubmissionMode||state?.submissionMode;
      const separate=connected&&['review','auto'].includes(workPolicy?.mode);
      const modeLabel=separate?'测验 · ':'';
      const courseTitle=active&&(state.current?.title||state.jobs[0]?.course);
      const showProgress=active&&!stopping&&!verifyStop&&!captcha&&!humanStop;
      const courseFraction=stats.courses>0?Math.max(0,Math.min(1,(stats.coursesDone||0)/stats.courses)):null;
      const chips = [];
      if (!connected && state) chips.push({ text: '离线 · 数据已过期', cls: 'amber' });
      if(active&&state.resumed)chips.push({text:'已恢复队列',cls:'mint'});
      if(connected&&state.submissionMode&&state.submissionMode!==nextMode){
        chips.push({text:(active?'本轮':'上轮')+' · '+(state.taskKind==='scan'||state.submissionMode==='单份审核提交'?'':modeLabel)+state.submissionMode,cls:'muted'});
        chips.push({text:'下次 · '+modeLabel+nextMode,cls:nextMode==='自动提交已开启'?'amber':'muted'});
      }
      if(stats.workReused)chips.push({text:'已复用 '+stats.workReused+' 题',cls:'mint'});
      if(stats.attachmentsRechecked)chips.push({text:'已复核附件 '+stats.attachmentsRechecked,cls:'mint'});
      if(stats.worksDrafted)chips.push({text:'本地草稿 '+stats.worksDrafted,cls:'mint'});
      if(connected&&!active&&state.manualRestartRequired&&!state.persistError)chips.push({text:'不会自动重启',cls:'muted'});
      if(active&&state?.videoClocks?.length)chips.push({text:'实测 '+state.videoClocks.map(x=>x.rate+'× · 预算余 '+Math.ceil(x.remaining/60)+' 分').join(' / '),cls:'mint'});
      if(active&&state?.videoRates?.length)chips.push({text:'播放器 '+state.videoRates.map(x=>x+'×').join(' / '),cls:'mint'});
      if(stats.visionCalls>0)chips.push({text:'宿主识图 '+(stats.visionRecognized||0)+' 张 · 请求 '+stats.visionCalls+' 次',cls:'mint'})
      if(stats.visionPending>0)chips.push({text:'识图待核 '+stats.visionPending+' 张',cls:'amber'})
      if(stats.videosConfirmed>0)chips.push({text:'视频已确认 '+stats.videosConfirmed,cls:'mint'});
      if(stats.quizzesPreviouslySubmitted>0)chips.push({text:'测验已有交卷记录 '+stats.quizzesPreviouslySubmitted,cls:'muted'});
      if (stats.nodesFailed) chips.push({ text: '节点失败 ' + stats.nodesFailed, cls: 'amber' });
      if (stats.pointsFrom>0&&Number.isFinite(stats.pointsTo))chips.push({text:'目录待办 '+stats.pointsFrom+' → '+stats.pointsTo,cls:''})
      for(const [key,label] of [['documentsConfirmed','文档回执'],['catalogDocReleased','目录解除'],['documentsPending','文档缺回执'],['quizLowQuestions','低置信度题']]){
        if(stats[key])chips.push({text:label+' '+stats[key],cls:['documentsPending','quizLowQuestions','unknownAttachments'].includes(key)?'amber':''})
      }
      if (stats.quizzesSolved) chips.push({ text: '测验 ' + stats.quizzesSolved, cls: '' });
      for(const [field,label] of [['attachmentsChanged','附件状态变化'],['workListFailed','作业列表读取失败'],['nodesDeferred','限额外节点'],['workListPartial','作业列表不完整'],['modelUnavailable','模型未就绪'],['nodesCardUnverified','卡片待核对'],['quizImageBlocked','测验图片待核对'],['discoveryUnverified','课程扫描待核对'],['videosUnconfirmed','视频待核对'],['nodesDocUnconfirmed','文档待核对'],['nodesQuizUnconfirmed','测验待核对'],['quizzesUnconfirmed','测验提交待核对'],['worksUnreadable','作业内容待核对'],['quizzesUnverified','测验回填待核对'],['worksUnverified','作业回填待核对'],['worksUnconfirmed','作业提交待核对'],['worksHeld','历史交卷保护'],['worksSkipped','作业未提交'],['worksFailed','作业失败'],['quizzesSkipped','测验跳过'],['skippedLowConfidence','低置信度跳过']]){
        if(stats[field]>0)chips.push({text:label+' '+stats[field]+(field==='worksUnverified'?' 份':''),cls:'amber'});
      }
      if(stats.workQuestionsUnverified>0)chips.push({text:'未核实 '+stats.workQuestionsUnverified+' 题',cls:'amber'});
      if (state && state.jobs && state.jobs.length) chips.push({ text: '任务 ' + state.jobs.length, cls: 'muted' });
      // OCR 依赖（别的电脑首次用时自动 pip 装，装好之前章节测验/验证码识别不可用）
      const pyd = (state && state.pydeps) || null;
      if (pyd && pyd.state && pyd.state !== 'ready') {
        if (pyd.state === 'installing') {
          chips.push({ text: 'OCR 依赖安装中 ' + (Number(pyd.progress) || 0) + '%', cls: 'amber', title: pyd.message || '首次使用会自动下载约 150MB 的识别依赖，装完即可做章节测验' });
        } else {
          chips.push({
            text: pyd.state==='checking'?'正在检查 OCR 依赖':pyd.state==='missing'?'OCR 依赖缺失 · 点击安装':pyd.state==='failed'?'OCR 安装失败 · 重试':'OCR 状态待检查',
            cls: 'amber',
            title: (pyd.message || '章节测验的字体解码和验证码识别需要它') + '（也可在命令里执行 /chaoxing doctor install）',
            onClick: ['missing','failed'].includes(pyd.state) ? () => act('pydeps-install') : undefined,
          });
        }
      }

      useEffect(() => {
        try { saveCourse(course); } catch (e) { /* ignore */ }
      }, [course]);

      useEffect(() => {
        try { saveMode(mode); } catch (e) { /* ignore */ }
      }, [mode]);

      // 轮询：1 个 /snapshot 请求；失败退避（2.5s→5s→10s→20s），成功立即恢复
      useEffect(() => {
        let alive = true;
        let timer = null;
        let fails = 0;
        let hidden = false;
        const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };
        const schedule = (ms) => {
          clear();
          if (!alive) return;
          timer = setTimeout(tick, Math.max(0, ms));
        };
        const tick = async () => {
          if (!alive) return;
          // 不可见时也继续轮询（只是放慢）：旧版直接跳过，窗口最小化/被挡时面板一直停在「未连接」
          const docHidden = (!shown.current&&!settingsShown.current) || (typeof document !== 'undefined' && !!document.hidden);
          hidden = docHidden;
          const epoch = ++epochRef.current;
          const t0 = nowMs();
          try {
            const snap = await getSnapshot(mode);
            if(!alive||epoch!==epochRef.current)return;
            fails = 0;
            setLatency(Math.round(nowMs() - t0));
            setLive(true);
            setVerifyStop(false);
            setState((prev) => (sameState(prev, snap.state) ? prev : snap.state));
            setText((prev) => (prev === snap.text ? prev : snap.text));
            setAt(Date.now());
            const elapsed=Number.isFinite(snap.state?.elapsedSec)?snap.state.elapsedSec:parseElapsed(snap.text);
            setClock(elapsed==null?null:{sec:elapsed,at:Date.now()});
            schedule(docHidden ? HIDDEN_POLL_MS : POLL_MS);
          } catch (e) {
            if (!alive||epoch!==epochRef.current) return;
            fails += 1;
            setLive(false);
            const why = String((e && e.message) || e || '').slice(0, 120);
            setText((prev) => prev || ('› 面板服务未连接' + (why ? '（' + why + '）' : '') +
              '\n  · 请检查 DSH 插件是否已启用' +
              '\n  · 正在自动重连，也可点实时输出旁的 ⟲ 重试'));
            schedule(Math.min(POLL_MS * Math.pow(2, Math.min(fails - 1, 3)), MAX_BACKOFF_MS));
          }
        };
        refreshRef.current = (wait=0) => { epochRef.current += 1; fails = 0; schedule(wait); };
        tick();
        const onVis = () => {
          if (typeof document !== 'undefined' && !document.hidden) {
            if (hidden) { hidden = false; refreshRef.current(); }
          }
        };
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
        return () => {
          alive = false;
          actionVersion.current++;
          clear();
          refreshRef.current = null;
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
        };
      }, []);

      useEffect(()=>{
        if(props.settingsVisible)refreshRef.current?.();
      },[props.settingsVisible]);
      useEffect(()=>{
        if(!props.visible||!props.openHistory||props.openHistory===openVersion.current)return;
        if(workHistory.current){
          openVersion.current=props.openHistory;
          workHistory.current.open=true;
          workHistory.current.scrollIntoView({block:'start'});
          workHistory.current.querySelector('summary')?.focus({preventScroll:true});
        }else if(connected&&state){
          openVersion.current=props.openHistory;
          setNotice({kind:'err',text:'还没有网页作业记录。请先核对作业提交方式，再运行作业任务。'});
        }
      },[props.openHistory,props.visible,state,connected]);
      const wasVisible=useRef(shown.current);
      useEffect(()=>{
        if(shown.current&&!wasVisible.current)refreshRef.current?.();
        wasVisible.current=shown.current;
      },[props.visible]);

      useEffect(() => {
        if (!notice) return undefined;
        const id = setTimeout(() => setNotice(null), notice.kind === 'err' ? 9000 : 5000);
        return () => clearTimeout(id);
      }, [notice]);

      useEffect(() => {
        const el = outRef.current;
        if (!el || !stickRef.current) return;
        el.scrollTop = el.scrollHeight;
      }, [text]);

      const act = async (key, payload) => {
        const workAction=key==='work-approve'||key==='work-policy'||key==='video-rate'||key==='task-order'||key==='image-vision';
        if(workAction&&workLocked)return {ok:false,text:'请在服务连接且任务空闲时重试。'};
        const cur = pendingRef.current;
        if (cur && key !== 'stop' && cur !== key) {
          setNotice({ kind: 'err', text: '正在执行「' + labelOf(cur) + '」，等它结束或点「停止」' });
          return null;
        }
        if (cur === key) return null;
        const c = String(course || '').trim();
        if (key === 'focus' && !c) {
          setNotice({ kind: 'err', text: '先在课程框里输入课程名，再点「确定」' });
          return null;
        }
        const body = workAction?{...payload,mode}:{mode};
        if (c&&!workAction) {
          body.course = c;
          if (NEEDS_COURSE.indexOf(key) >= 0) body.courses = [c];
        }
        const version=++actionVersion.current;
        pendingRef.current = key;
        setPending(key);
        setNotice(null);
        try {
          const j = await postAction(key, body);
          if(actionVersion.current!==version)return null;
          const ok = !!(j && j.ok === true);
          if (ok) {
            let msg = j && j.text ? String(j.text) : '已执行「' + labelOf(key) + '」';
            if (key === 'refresh'&&typeof j.text!=='string') throw new Error('未收到进度文本');
            if (key === 'refresh') msg = '进度已刷新';
            setNotice({ kind: 'ok', text: msg });
            if(key==='stop')setVerifyStop(true);
            if((key==='work-policy'||key==='video-rate'||key==='task-order'||key==='image-vision')&&j.workPolicy){
              setState(prev=>({...prev,workPolicy:j.workPolicy}));
            }
            if (key === 'refresh' && j && typeof j.text === 'string') {
              // Drop any in-flight older snapshot without turning polling off.
              const t = j.text;
              setText(t);
              setAt(Date.now());
              const el = parseElapsed(t);
              if(el!=null)setClock({sec:el,at:Date.now()});
              refreshRef.current?.(connected?POLL_MS:0);
            } else if (refreshRef.current) {
              refreshRef.current();
            }
          } else {
            setNotice({ kind: 'err', text: (j && j.text) ? String(j.text) : '操作失败' });
            refreshRef.current?.();
          }
          return j;
        } catch (e) {
          if(actionVersion.current!==version)return null;
          const m = e?.message || '连接中断';
          if(key==='stop')setVerifyStop(true);
          setNotice({kind:'err',text:'「'+labelOf(key)+'」结果未确认。'+m+'，请核对任务状态。'});
          refreshRef.current?.();
          return null;
        } finally {
          if(actionVersion.current===version){pendingRef.current = '';setPending('')}
        }
      };

      // Keep settings on the same authenticated snapshot and serialized
      // action queue as the task controls. No separate local preference.
      const latestAction=useRef(null);
      const reportPolicy=useRef(props.onPolicy);
      latestAction.current=act;
      reportPolicy.current=props.onPolicy;
      useEffect(()=>{
        reportPolicy.current?.({
          live,policy:workPolicy,busy:workBusy||!!props.paused||!!props.draftBusy,
          pending:!!pending,
          vision:enabled=>latestAction.current('image-vision',{enabled,confirmed:true}),
          order:order=>latestAction.current('task-order',{order,confirmed:true}),
          speed:rate=>latestAction.current('video-rate',{rate,confirmed:true}),
          update:policy=>latestAction.current('work-policy',{policy,confirmed:true}),
          refresh:()=>refreshRef.current?.()
        });
      },[live,workPolicy,workBusy,pending,props.paused,props.draftBusy]);

      const onOutScroll = () => {
        const el = outRef.current;
        if (!el) return;
        const near = el.scrollHeight - el.scrollTop - el.clientHeight < 28;
        stickRef.current = near;
        setBottom((prev) => (prev === near ? prev : near));
      };

      const jumpToBottom = () => {
        const el = outRef.current;
        if (!el) return;
        el.scrollTop = el.scrollHeight;
        stickRef.current = true;
        setBottom(true);
      };

      const copyText = async () => {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text || '');
          } else {
            const ta = document.createElement('textarea');
            ta.value = text || '';
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
          }
          setNotice({ kind: 'ok', text: '已复制当前进度文本' });
        } catch (e) {
          setNotice({ kind: 'err', text: '复制失败：' + (e && e.message ? e.message : e) });
        }
      };

      const lines = useMemo(() => {
        const raw = String(text || '');
        if (!raw.trim()) return [];
        const all = raw.split('\n');
        const tail = all.length > MAX_LINES ? all.slice(all.length - MAX_LINES) : all;
        return tail.map((l, i) => ({ k: i, cls: lineClass(l), t: l === '' ? ' ' : l }));
      }, [text]);

      const needsAttention = connected && !active && !stopping && (phase==='error' || state?.persistError || phase==='done' && reviewNeeded);
      const pillCls = live === false ? ' off' : (humanStop||captcha||stopping||verifyStop||needsAttention) ? ' wait' : active ? ' on' : ' idle';


      const baseSec = clock?.sec || 0;
      const baseAt = clock?.at || at;

      const syncLabel = live === false
        ? '未连接 · 重连中'
        : at
          ? '同步 ' + fmtTime(at) + (latency ? ' · ' + latency + 'ms' : '')
          : '等待数据';

      const emptyTitle = live === null
        ? '正在连接面板服务…'
        : live === false
          ? '面板服务未连接'
            : '还没有进度输出';
      const emptyTip = live === false
        ? '请检查 DSH 的任务服务，面板会自动重连'
          : '开始任务后这里会滚动显示实时进度';

      return h('div', { className: 'cx-root' },
        h('div', { className: 'cx-head'+(showProgress?' is-running':needsAttention||humanStop?' needs-attention':'') },
          h(Water),
          h('div', { className: 'cx-phase' },
            h('span',{className:'cx-tagline',title:courseTitle||undefined},courseTitle||'网页版 · 任务进度'),
            h('span',{className:'cx-pill'+pillCls,'aria-live':'polite',title:'阶段：'+headLabel},
              h('i',{className:'cx-dot','aria-hidden':'true'}),live===false?'未连接':live===null?'连接中':stopping||verifyStop?'收尾中':humanStop||captcha?'请接手':active?'运行中':needsAttention?'请核对':resumeInfo?.count?'可继续':'空闲')
          ),
          h('div',{className:'cx-phase'},
            h('b',{'aria-live':'polite'},headLabel),
            h(Elapsed,{base:baseSec,at:baseAt,active:active&&shown.current})
          ),
          h('div',{className:'cx-overview'},
            h('span',null,'课程 ',h('b',null,stats.coursesDone||0),stats.courses?' / '+stats.courses:''),
            h('span',null,stats.nodesPlanned?'余下节点 ':'节点 ',h('b',null,stats.nodesPlanned?(stats.nodesRemaining||0):(stats.nodesDone||0))),
            h('span',null,'作业 ',h('b',null,stats.nodesPlanned&&!stats.worksChecked&&!stats.worksPlanned?'—':stats.worksSolved||0),stats.worksPlanned?' / '+stats.worksPlanned:'')
          ),
          stats.nodesPlanned>0?h('details',{className:'cx-plan'},
            h('summary',null,'已进入 '+(stats.nodesEntered||0)+' / '+stats.nodesPlanned+' · 未进入 '+(stats.nodesUnseen||0)+' · 待核对 '+(stats.nodesReview||0)),
            h('p',null,'已处理完成 '+(stats.nodesDone||0)+' · 跳过 '+(stats.nodesSkipped||0)+' · 失败 '+(stats.nodesFailed||0)),
            h('p',null,'处理中 '+(stats.nodesActive||0)+'（含排队 '+(stats.nodesWaiting||0)+'） · 待重试 '+(stats.nodesRetry||0)+' · 中断 '+(stats.nodesInterrupted||0)),
            stats.nodesClearedUnseen?h('p',null,'未进入的节点中有 '+stats.nodesClearedUnseen+' 个已由目录确认完成。'):null,
            (stats.workReused||stats.workGenerated)?h('p',null,'作业草稿复用 '+(stats.workReused||0)+' 题 · 本轮交模型 '+(stats.workGenerated||0)+' 题'):null,
            h('p',null,'剩余处理量 '+(stats.nodesRemaining||0)+'，含未进入且待办、处理中、待重试与中断。待核对另列。'),
            !stats.worksChecked?h('p',null,'尚无作业列表核验结果。'):null
          ):null,
          showProgress?h('div',{className:'cx-bar'+(courseFraction==null?' pulse':''),role:'progressbar',
            'aria-label':'课程完成进度','aria-valuenow':courseFraction==null?undefined:Math.round(courseFraction*100)},
            h('i',{style:courseFraction==null?undefined:{width:(100*courseFraction)+'%'}})):null
        ),

        h('div',{className:'cx-actions'},
        h('div',{className:'cx-cap cx-quick'},
          h('button',{type:'button',className:'cx-web-link',onClick:()=>act('web'),disabled:!!pending,title:'在 Edge 中打开学习通网页版'},icon('web'),'网页版 ↗'),
          h('button',{type:'button',className:'cx-cache-link',onClick:()=>props.jump(4)},icon('cache'),'缓存清理 ›')
        ),
        humanStop||captcha?h('div',{role:'alert',className:'cx-attention'},icon('shield'),h('span',null,humanStop?
          '已检测到人工验证。请在原网页完成验证，再手动启动任务。':'请在学习通原网页按提示完成人工验证。')):null,
        h('div', { className: 'cx-course' },
          h('div', { className: 'cx-cap' },
            h('span', null, '目标课程'),
            h('span', { className: 'cx-cap-hint' }, course.trim()?(active?'确定会切换任务':'确定即开始此课'):'单课操作请先填写')
          ),
          h('div', { className: 'cx-row' },
            h('div', { className: 'cx-inputwrap' },
              h('input', {
                className: 'cx-input',
                value: course,
                placeholder: '输入课程名',
                'aria-label': '目标课程',
                onChange: (e) => setCourse(e.target.value),
                onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); try { e.target.blur(); } catch (err) { /* ignore */ } } },
              }),
              course ? h('button', {
                type: 'button',
                className: 'cx-clear',
                title: '清空课程名',
                'aria-label': '清空课程名',
                onClick: () => setCourse(''),
              }, '×') : null
            ),
            h('button', {
              type: 'button',
              className: 'cx-ok',
              disabled: !String(course || '').trim() || !!pending || blockStart,
              title: '用这门课重新开始自动任务（会中断当前队列，只跑这一门）',
              onClick: () => act('focus'),
            }, pending === 'focus' ? h('span', { className: 'cx-spin', 'aria-hidden': 'true' }) : '确定')
          )
        ),

        h('div', { className: 'cx-controls' },
          h('div',{className:'cx-scope','data-mode':!connected?'':nextMode==='自动提交已开启'?'auto':'review'},h('span',null,course.trim()?'仅指定课程':resumeInfo?.count?'可续'+(resumeInfo.worksOnly?'作业':'队列')+' · '+resumeInfo.count+' 门':'全部课程'),
            h('b',{'aria-live':'polite',title:'下一次启动任务使用的提交设置'},connected?(modeLabel+(nextMode||'提交设置未知')):(live===null?'读取提交设置…':'设置待刷新'))),
          connected&&workPolicy?h(WorkBanner,{policy:workPolicy,active,scan:state.taskKind==='scan',resumeInfo,onSettings:()=>props.jump(4)}):null,
          h('div', { className: 'cx-cta' },
            CTA.map((b) => h(ActionButton, {
              key: b.key,
              item: Object.assign({}, b, { title: b.key === 'start' ? '开始/继续自动任务' : '停止所有任务（不会自动恢复）' }),
              pending,
              disabled: b.key==='start'&&blockStart,
              onAct: act,
            }))
          ),
          state?.canPause && !stopping && !captcha ? h('button',{type:'button',className:'xc-btn plain',onClick:()=>act('pause'),disabled:!!pending},'暂停并保留进度'):null,
          h('div', { className: 'cx-tools', role: 'group', 'aria-label': '任务操作' },
            CORE.concat(AUX).map((b) => h(ActionButton, {
              key: b.key,
              item: Object.assign({}, b, {
                title: b.needsCourse && String(course || '').trim()
                  ? b.label + '：只处理《' + String(course).trim() + '》'
                  : b.label,
              }),
              pending,
              disabled: !!b.needsCourse&&blockStart,
              onAct: act,
            }))
          )
        ),

        chips.length ? h('div', { className: 'cx-metrics' },
          chips.length ? h('div', { className: 'cx-chips' },
            chips.map((c, i) => h('span', {
              key: i,
              className: 'cx-chip ' + c.cls + (c.onClick ? ' cx-chip-btn' : ''),
              title: c.title || undefined,
              role: c.onClick ? 'button' : undefined,
              tabIndex: c.onClick ? 0 : undefined,
              onClick: c.onClick || undefined,
              onKeyDown: c.onClick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); c.onClick(); } } : undefined,
            }, c.text))
          ) : null,

        ) : null,

        h(CourseReview,{stats}),
        stats.quizReview?.length?h('details',{className:'cx-work-history cx-review'},
          h('summary',null,'测验逐题复核',h('small',null,stats.quizReview.length+' 份')),
          stats.quizReview.map((r,i)=>h('details',{key:i,className:'cx-plan'},
            h('summary',null,(stats.courses>1&&r.courseNo?'课程 '+r.courseNo+' · ':'')+(r.section?'章节 '+r.section:'节点 '+r.ordinal)+' · 卡 '+(r.card+1)+' / 卷 '+(r.frame+1)+' · '+(r.kind==='low'?'低置信度':'图片')),
            r.issues?.length?r.issues.map((x,j)=>h('p',{key:j},'第 '+x.number+' 题'+(x.option?' · 选项 '+x.option:'')+'　'+
              (r.kind==='low'?(x.score==null?'分数缺失':x.score+'% / 门槛 '+r.threshold+'%'):
              ({'vision-timeout':'宿主识图超时','vision-unavailable':'宿主模型不支持图片或服务不可用','vision-incomplete':'题图转写不完整','vision-conflict':'宿主识图复核未通过','diagram-review':'图形答案未通过独立复算','line-diagram':'线路或结构图，需核对连接关系','complex-image':'复杂图形或公式','ambiguous-stroke':'可能为运算符','unrecognized':'符号无法辨认'}[x.code]||'图片不可读'))))
              :h('p',null,'旧记录没有可核实的题号。')
          ))):null,
        caution&&!humanStop&&!captcha?h('div',{className:'cx-attention',role:'status'},icon('shield'),h('span',null,caution)):null,
        connected && state?.workReports?.length ? h('details',{className:'cx-work-history',ref:workHistory,
          onToggle:e=>{if(!e.currentTarget.open)setArmed(null)}},
          h('summary',null,'作业结果与本地草稿',h('small',null,'最近 '+state.workReports.length+' 份')),
          h('div',{className:'cx-work-list'},state.workReports.map(row=>h(WorkResult,{
            row,key:row.id+row.at,visible:shown.current,locked:workLocked,attempts,armed,setArmed,
            onApprove:data=>act('work-approve',data)
          })))):null,
        h(Notice, { notice: notice, onClose: () => setNotice(null) }),
        state?.cleanup&&!active?h('button',{type:'button',className:'cx-last',onClick:()=>props.jump(4)},
          state.cleanup.retained?'部分缓存已保留，点击查看':'最近清理 '+state.cleanup.deleted+' 个临时文件 ›'):null,
        ),

        h('div', { className: 'cx-console' },
          h('div', { className: 'cx-console-head' },
            h('span', { className: 'cx-console-title' + (active ? ' on' : '') },
              h('i', { className: 'cx-live-dot', 'aria-hidden': 'true' }),
              '实时输出'
            ),
            h('span', { className: 'cx-sync' }, syncLabel),
            h('button', { type: 'button', className: 'cx-tool', title: '立即重新连接', 'aria-label': '立即重新连接', onClick: () => { if (refreshRef.current) refreshRef.current(); } }, '⟲'),
            h('button', { type: 'button', className: 'cx-tool', title: '复制进度文本', 'aria-label': '复制进度文本', onClick: copyText }, '⧉')
          ),
          connected&&!active&&!humanStop&&!caution&&resumeInfo?.count?h('div',{className:'cx-resume'},
            h('b',null,'上轮任务可继续'),h('span',null,'保留原有范围与提交限制。点“开始”继续，点“停止”清空队列。')):null,
          h('div', {
            className: 'cx-out',
            ref: outRef,
            onScroll: onOutScroll,
            role: 'log',
            'aria-live': 'off',
            'aria-label': '实时进度输出',
          },
            lines.length
              ? lines.map((l) => h('div', { key: l.k, className: l.cls }, l.t))
              : h('div', { className: 'cx-empty' },
                  h('div', { className: 'cx-e-glyph', 'aria-hidden': 'true' }, '◌'),
                  h('div', null, emptyTitle),
                  h('div', { className: 'cx-e-tip' }, emptyTip)
                )
          ),
          !bottom && lines.length ? h('button', { type: 'button', className: 'cx-jump', onClick: jumpToBottom }, '↓ 最新') : null
        ),

        h('div', { className: 'cx-foot' },
          
          h('b', null, connected?'DSH 认证通道':'尚未连接'),
          
          h('span', null, connected?' · ' + (POLL_MS / 1000) + ' 秒刷新':' · 自动重连'),
          h('span', null, ' · v' + VERSION)
        )
      );
    }

    return {Tasks:props=>h(PanelBoundary,null,h(Panel,props)),WorkPolicy}
}
