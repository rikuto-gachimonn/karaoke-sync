import { diagnosticDocument } from './diagnosticExport';
import { ExplanationScope } from './ExplanationScope';
import { showLiveAdjustmentControls } from './features';
import { CloseSettingsButton } from './CloseSettingsButton';
import { defaultDisplayPreferences, loadDisplayPreferences, writeDisplayPreferences, type DisplayPreferences } from '../app/displayPreferences';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AppServices } from '../app/createApp';
import { LiveHistory, liveRecommendation, captureStartPosition } from '../domain/liveRecommendation';
import { aggregateSessionLogs, latencySummary } from '../diagnostics/latency';
import { settings } from '../config/settings';
import { playbackPlan, triggerPosition, selectedTrigger, triggerLabels, adoptThreshold, adjustPosition, adjustEffectiveStart, resetStartAdjustment, environments, environmentLabels, type SyncInput } from '../domain/sync';
import { phaseLabels } from '../session/controller';
import { compensationDefaults, type Compensation } from '../youtube-probe/compensation';
import { defaultDetectionProfile, selectDetectionProfile, existingDetectionProfile, detectionModeFor, detectionModeLabels, withDetectionProfile, type DetectionMode } from '../app/detectionModes';
import type { ModeProfile, SyncProfile } from '../app/preferences';
import { saveSyncProfile, loadSyncProfile } from '../app/preferences';
import { SongLibrary, emptyLibrary, setSongProfile, type Library, type Song, type Service } from '../library/model';
import { planAudioSettings, refreshAppliedAudioInput } from '../library/audioSettings';
import { selectSong } from '../library/selection';
import { SongLibraryPanel } from './SongLibraryPanel';
import { openPanel, cancelAutomaticScroll, createPlaybackNavigator } from './navigation';
import { collapseSettings, preparationAccepted } from './panelBehavior';
import { SingingPositionInput } from './SingingPositionInput';
import { StartTriggerSettings } from './StartTriggerSettings';
import { StartPositionSummary } from './StartPositionSummary';
import { VolumeMeter } from './VolumeMeter';
import { YouTubeErrorHelp } from './YouTubeErrorHelp';
import { ChromeOpen } from './ChromeOpen';
import { PlaybackTime } from './PlaybackTime';
import { CalibrationPanel } from './CalibrationPanel';

export function App({ controller, preview, simulation, mode, setRetainMic, meter, calibration, stopAll, setPreviewVolume }: AppServices) {
  const [displayInitial] = useState(() => { try { return loadDisplayPreferences(localStorage); } catch (error) { return { value: { ...defaultDisplayPreferences }, error: String(error) }; } });
  const [display, setDisplay] = useState(displayInitial.value);
  const [displayError, setDisplayError] = useState(displayInitial.error);
  useEffect(() => { setPreviewVolume(display.volumePercent); }, [display.volumePercent, setPreviewVolume]);
  function changeDisplay(next: DisplayPreferences) {
    setDisplay(next); setPreviewVolume(next.volumePercent);
    try { writeDisplayPreferences(localStorage, next); setDisplayError(''); }
    catch (error) { setDisplayError(`表示・確認音設定を保存できません。今回の画面には反映済みです: ${String(error)}`); }
  }
  const previewState = useSyncExternalStore(preview.subscribe, preview.getSnapshot, preview.getSnapshot);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const logVersion=useSyncExternalStore(controller.log.subscribe, controller.log.getVersion, controller.log.getVersion);
  const trialSnapshot=useMemo(()=>controller.exportTrials(),[controller,logVersion]);
  const latency=useMemo(()=>latencySummary(trialSnapshot.trials),[trialSnapshot]);
  const measurement = useSyncExternalStore(calibration.subscribe, calibration.getSnapshot, calibration.getSnapshot);
  const [audioExpanded, setAudioExpanded] = useState(true);
  const audioSettingsRef = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    const expand = () => {
      if (audioSettingsRef.current) audioSettingsRef.current.open = true;
      setAudioExpanded(true);
    };
    expand();
    window.addEventListener('pageshow', expand);
    return () => window.removeEventListener('pageshow', expand);
  }, []);
  const [initialProfile] = useState(() => {
    try { return { profile: selectDetectionProfile(loadSyncProfile(localStorage, 'dQw4w9WgXcQ', 'DAM', 4), 'dQw4w9WgXcQ', 'DAM', 'vocal', mode), error: '' }; }
    catch (error) { return { profile: defaultDetectionProfile('dQw4w9WgXcQ', 'DAM', 'vocal', mode), error: `保存設定を読み込めません: ${String(error)}` }; }
  });
  const [retainMic, setRetain] = useState(initialProfile.profile.retainMic);
  const [saveMessage, setSaveMessage] = useState(initialProfile.error);
  const [historyStatus]=useState(()=>{try{return {store:new LiveHistory(localStorage),error:''};}catch(error){return {store:undefined,error:String(error)};}});
  const emptyResults=useState<ReturnType<LiveHistory['getSnapshot']>>([])[0];
  const results=useSyncExternalStore(historyStatus.store?.subscribe??(()=>()=>{}),historyStatus.store?.getSnapshot??(()=>emptyResults),()=>emptyResults);
  const [historyError,setHistoryError]=useState('');
  const [importedLatency,setImportedLatency]=useState<ReturnType<typeof aggregateSessionLogs>>();
  const [latencyError,setLatencyError]=useState('');const latencyImportId=useRef(0);
  useEffect(()=>{try{const exported=controller.exportTrials();historyStatus.store?.capture(exported.runId,exported.trials);}catch(error){setHistoryError(String(error));}},[controller,historyStatus.store,logVersion,state.liveAdjustmentMs,state.phase]);
  const [libraryStatus] = useState(() => {
    try { return { store: new SongLibrary(localStorage, 4), error: '' }; }
    catch (error) { return { store: undefined, error: String(error) }; }
  });
  const [library, setLibrary] = useState<Library>(() => libraryStatus.store?.snapshot() ?? emptyLibrary());
  const [selectedVideoId, setSelectedVideoId] = useState<string>();
  const [switchingSong, setSwitchingSong] = useState(false);
  const [input, setInput] = useState<SyncInput>(() => structuredClone(initialProfile.profile.input));
  const modeDrafts = useRef(new Map<string, ModeProfile>());
  const detectionMode = detectionModeFor(input);
  const draftKey = (videoId: string, service: Service, value: DetectionMode) => `${videoId}:${service}:${value}`;
  function savedContainer(videoId = input.videoId, service = input.service): SyncProfile | undefined {
    return library.songs.find(song => song.videoId === videoId && song.videoId === selectedVideoId)?.profiles[service] ?? loadSyncProfile(localStorage, videoId, service, 4);
  }
  function savedMode(videoId = input.videoId, service = input.service) {
    return existingDetectionProfile(savedContainer(videoId, service), detectionMode);
  }
  function changeDetectionMode(next: DetectionMode) {
    if (active || next === detectionMode) return;
    try {
      modeDrafts.current.set(draftKey(input.videoId, input.service, detectionMode), { input: structuredClone(input), retainMic });
      const profile = modeDrafts.current.get(draftKey(input.videoId, input.service, next)) ??
        selectDetectionProfile(savedContainer(), input.videoId, input.service, next, mode);
      setInput(structuredClone(profile.input)); setRetain(profile.retainMic); setRetainMic(profile.retainMic);
      setSaveMessage(`${detectionModeLabels[next]}の設定を読み込みました。未保存のモードは初期値です。変更は保存してください`);
    } catch (error) { setSaveMessage(`モードを変更できません: ${String(error)}`); }
  }
  const [audioPlan, setAudioPlan] = useState<ReturnType<typeof planAudioSettings>>();
  const [applyingAudio, setApplyingAudio] = useState(false);
  const playbackControls = ['playing', 'paused', 'buffering', 'starting'].includes(state.phase);
  const showPlaybackActions = playbackControls || state.phase === 'waiting';
  const active = !state.canPrepare || switchingSong || measurement.busy || applyingAudio || !!audioPlan || previewState.busy;
  const preparedGeneration = useRef(state.generation);
  const [playbackNavigation] = useState(() => createPlaybackNavigator(undefined, undefined, controller.getSnapshot, () => preview.getSnapshot().busy));
  function foldSettings() { cancelAutomaticScroll(); collapseSettings(); setAudioExpanded(false); }
  function prepareSession(action: () => unknown) {
    const before = controller.getSnapshot(); action(); const after = controller.getSnapshot();
    if (preparationAccepted(before, after)) { preparedGeneration.current = after.generation; foldSettings(); }
  }
  function startDetection() {
    if (active || !controller.getSnapshot().canPrepare) return;
    setSaveMessage(''); setRetainMic(retainMic);
    prepareSession(() => controller.prepare(input));
  }
  function stopSession() {
    foldSettings(); setAudioPlan(undefined);
    void stopAll();
  }
  useLayoutEffect(() => {
    if (preparedGeneration.current !== state.generation) {
      preparedGeneration.current = state.generation;
      if (!state.canPrepare && state.phase !== 'error') foldSettings();
    }
  }, [state.generation, state.canPrepare, state.phase]);
  useLayoutEffect(() => { playbackNavigation.observe(state); }, [playbackNavigation, state.generation, state.phase, previewState.busy]);
  useEffect(() => () => playbackNavigation.cancel(), [playbackNavigation]);
  function libraryChanged(next: Library) {
    setLibrary(next);
    if (selectedVideoId && !next.songs.some(song => song.videoId === selectedVideoId)) {
      setSelectedVideoId(undefined); modeDrafts.current.clear(); setInput(defaultDetectionProfile('', input.service, 'vocal', mode).input);
    }
  }
  async function chooseSong(song: Song, service: Service = input.service) {
    if (switchingSong || audioPlan || applyingAudio) return false;
    setSwitchingSong(true);
    try {
      await calibration.reset();
      if(calibration.getSnapshot().busy) throw new Error('測定資源の回収が未完了です。解放後に再試行してください');
      await selectSong(controller, song, service, mode, () => loadSyncProfile(localStorage, song.videoId, service, 4));
      const container = song.profiles[service] ?? loadSyncProfile(localStorage, song.videoId, service, 4);
      const profile = selectDetectionProfile(container, song.videoId, service, detectionMode, mode);
      modeDrafts.current.clear();
      setInput(profile.input); setRetain(profile.retainMic); setRetainMic(profile.retainMic); setSelectedVideoId(song.videoId);
      setSaveMessage(`${song.title} / ${environmentLabels[service]}を読み込みました。設定が未保存なら初期値です。変更は保存してください`); return true;
    } catch (error) { setSaveMessage(`曲を変更できません: ${String(error)}`); return false; }
    finally { setSwitchingSong(false); }
  }
  function initialProfiles(videoId: string): Song['profiles'] {
    const profiles: Song['profiles'] = {};
    for (const service of environments) {
      const existing = loadSyncProfile(localStorage, videoId, service, 4);
      if (existing) profiles[service] = existing;
    }
    if (videoId === input.videoId) profiles[input.service] = withDetectionProfile(profiles[input.service], { input: structuredClone(input), retainMic });
    return profiles;
  }
  function saveCurrentSettings(next: SyncInput = input, nextRetain = retainMic) {
    try {
      const profile = withDetectionProfile(savedContainer(next.videoId, next.service), { input: next, retainMic: nextRetain });
      if (selectedVideoId) {
        if (!libraryStatus.store) throw new Error('曲リストを読み込めません');
        libraryChanged(libraryStatus.store.commit(setSongProfile(library, selectedVideoId, profile)));
        setSaveMessage(`${detectionModeLabels[detectionModeFor(next)]}の設定を曲リストへ保存しました（JSONバックアップ対象）`);
      } else { saveSyncProfile(localStorage, profile, 4); setSaveMessage('手入力動画・環境の同期設定をv4モード別領域へ保存しました。曲登録で曲リストへ引き継げます'); }
      modeDrafts.current.set(draftKey(next.videoId, next.service, detectionModeFor(next)), { input: structuredClone(next), retainMic: nextRetain });
      return true;
    } catch (error) { setSaveMessage(`保存できません: ${String(error)}`); return false; }
  }
  function previewAudioSettings() {
    if (active) return;
    try {
      if (!libraryStatus.store) throw new Error('曲リストを読み込めません');
      setAudioPlan(planAudioSettings(library, { threshold: input.threshold, durationMs: input.durationMs },
        (videoId, service) => loadSyncProfile(localStorage, videoId, service, 4), detectionMode, mode));
      setSaveMessage('');
    } catch (error) { setSaveMessage(`一括適用できません: ${String(error)}`); }
  }
  async function applyAudioSettings() {
    if (!audioPlan || applyingAudio) return;
    setApplyingAudio(true);
    setSaveMessage('音検知設定を適用中…');
    // Allow the busy state to paint before the synchronous, single-key commit.
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    try {
      if (!libraryStatus.store) throw new Error('曲リストを読み込めません');
      if (JSON.stringify(libraryStatus.store.snapshot()) !== audioPlan.source) throw new Error('確認中に曲リストが更新されました。内容を確認してやり直してください');
      for (const item of audioPlan.fallbackSources) {
        if (JSON.stringify(loadSyncProfile(localStorage, item.videoId, item.service, 4)) !== item.source) throw new Error('確認中に保存設定が更新されました。やり直してください');
      }
      libraryChanged(libraryStatus.store.commit(audioPlan.library));
      for (const song of audioPlan.library.songs) for (const service of environments) {
        if (audioPlan.detectionMode && existingDetectionProfile(song.profiles[service], audioPlan.detectionMode)) modeDrafts.current.delete(draftKey(song.videoId, service, audioPlan.detectionMode));
      }
      setInput(previous => refreshAppliedAudioInput(previous, audioPlan));
      setSaveMessage(`${detectionModeLabels[audioPlan.detectionMode!]}の${audioPlan.songCount}曲・${audioPlan.profileCount}件に音検知設定を適用しました（新規作成${audioPlan.createdCount}件）`);
    } catch (error) { setSaveMessage(`一括適用に失敗しました: ${String(error)}`); }
    finally { setApplyingAudio(false); setAudioPlan(undefined); }
  }
  function numeric(key: 'savedPositionSec' | 'offsetSec' | 'threshold' | 'durationMs', value: string) {
    setInput(previous => ({ ...previous, [key]: value === '' ? NaN : Number(value) }));
  }
  const logs = controller.log.snapshot();
  const compensation = input.compensation ?? compensationDefaults;
  function changeCompensation(patch: Partial<Compensation>) {
    setInput(previous => ({ ...previous, compensation: { ...(previous.compensation ?? compensationDefaults), ...patch } }));
  }
  function stepCompensation(steps: number) {
    const mode = compensation.mode === 'wait' || compensation.mode === 'combined' ? 'combined' : 'position';
    changeCompensation({ mode, offsetMs: Math.max(-86400000, Math.min(86400000, (Number.isFinite(compensation.offsetMs) ? compensation.offsetMs : 0) + steps * settings.positionStepMs)) });
  }

  let effectiveDisplay = '入力値を確認してください';
  try { effectiveDisplay = `${playbackPlan(input).seekSec.toFixed(3)} 秒`; } catch { /* 不正入力は準備時にも検証 */ }
  function stepEffective(deltaMs: number) {
    try { setInput(adjustEffectiveStart(input, deltaMs)); }
    catch (error) { setSaveMessage(String(error)); }
  }
  const result=[...results].reverse().find(item=>item.input.videoId===input.videoId&&item.input.service===input.service&&selectedTrigger(item.input)===selectedTrigger(input));
  let recommendation:ReturnType<typeof liveRecommendation>|undefined;
  let savedForRecommendation:SyncInput|undefined;
  let savedRetain=retainMic;
  let recommendationError='';
  try {
    if(result){
      const profile = savedMode();
      savedForRecommendation=profile?.input??result.input;savedRetain=profile?.retainMic??result.retainMic;
      recommendation=liveRecommendation(result,savedForRecommendation);
    }
  }catch(error){recommendationError=String(error);}
  function adoptResult(){
    if(!result||!recommendation||!savedForRecommendation||switchingSong||measurement.busy||previewState.busy||applyingAudio||!!audioPlan||(!state.canPrepare&&state.phase!=='playing'))return;
    try {
      // 未保存の編集や別の操作による保存を黙って失わない。
      const latest = savedMode()?.input ?? result.input;
      if(JSON.stringify(latest)!==JSON.stringify(savedForRecommendation))throw new Error('保存設定が変わりました。再確認してください');
      if(recommendation.remainingMs===0){setSaveMessage('この補正結果は採用済みです');return;}
      if((JSON.stringify(input)!==JSON.stringify(latest)||retainMic!==savedRetain)&&!window.confirm('未保存の画面設定があります。推奨値は保存済み設定（未保存なら試行開始時設定）を基に計算します。置き換えて保存しますか？'))return;
      if(saveCurrentSettings(recommendation.next,savedRetain)){setInput(recommendation.next);setRetain(savedRetain);setRetainMic(savedRetain);controller.log.add(state.generation,'recommendation.applied',JSON.stringify({resultId:result.id,deltaMs:recommendation.remainingMs}));setSaveMessage('推奨値を採用・保存しました。基準位置は維持し、次回準備から反映します');}
    }catch(error){setSaveMessage(String(error));}
  }
  const confirmedPlayback = state.phase === 'playing' || trialSnapshot.trials.some(trial => trial.id === state.generation && trial.playingConfirmedMs !== undefined);
  const compactPlayback = confirmedPlayback && ['playing', 'buffering'].includes(state.phase);
  const playbackNeedsAttention = !!state.resourceWarning || state.canRecoverAcquisition || previewState.busy || previewState.phase === 'error' || measurement.busy || measurement.phase === 'error';
  return <main className="karaoke-app">
    <header className="app-header"><div className="app-title-actions"><h1>SyncLab</h1><a className="guide-link" href={active ? undefined : `${import.meta.env.BASE_URL}guide/synclab-guide.png`} role="link" aria-disabled={active || undefined} tabIndex={active ? -1 : 0} title={active ? '検知・再生・プレビューを停止してから開いてください' : 'ガイド画像を別タブで開きます'} target="_blank" rel="noopener noreferrer" aria-label="使い方ガイド（画像を別タブで開きます）">使い方ガイド</a></div><span>{mode === 'simulation' ? '模擬モード' : '実接続'}</span></header>
    <p className="session-notice" role="status" aria-live="polite">{state.notice}</p>
      {(historyStatus.error||historyError)&&<p role="alert">補正結果の記録: {historyStatus.error||historyError}。元データを上書きせず保持します。</p>}
      {recommendationError&&<p role="alert">推奨値を計算できません: {recommendationError}</p>}
    <div className="performance-area">
      <section id="current-song" className="current-song" aria-label="選択中の曲" tabIndex={-1}>
        <div><h2>{library.songs.find(song => song.videoId === selectedVideoId)?.title ?? '手入力の動画'}</h2>
        <p>{library.songs.find(song => song.videoId === selectedVideoId)?.artist || input.videoId || '曲を選択してください'}</p><small aria-label="現在の機種と検知モード">{environmentLabels[input.service]} / {detectionModeLabels[detectionMode]}</small></div>
        <button aria-controls="song-picker" onClick={() => openPanel('song-picker')}>曲を変更</button>
      </section>
      <details id="audio-settings" className="normal-settings tool-panel" ref={audioSettingsRef} open={audioExpanded} onToggle={event => setAudioExpanded(event.currentTarget.open)}><summary>音声検知</summary><div className="panel-body"><ExplanationScope label="音声検知"><fieldset disabled={active}><legend>音検知・設定保存</legend>
        <StartTriggerSettings input={input} disabled={active} onChange={next => { if (!active) setInput(next); }} onModeChange={changeDetectionMode} />
        <label>音量しきい値<input type="number" min="0" max="1" step="0.005" value={Number.isNaN(input.threshold) ? '' : input.threshold} onChange={event => numeric('threshold', event.target.value)} /></label>
        <label>継続時間（ms）<input type="number" min="0" max={settings.maxDurationMs} step="10" value={Number.isNaN(input.durationMs) ? '' : input.durationMs} onChange={event => numeric('durationMs', event.target.value)} /></label>
        <div className="actions"><button onClick={() => saveCurrentSettings()}>この設定を保存</button></div>
        <small>保存・一括適用の対象: {detectionModeLabels[detectionMode]}。他のモードは変更しません。</small>
        <details id="audio-details" className="audio-details"><summary>詳細（自動補正{input.autoCompensateDetectionDuration === true ? 'ON' : 'OFF'}・復元・全曲に適用）</summary><div className="audio-details-body">
        <label className="auto-duration"><input type="checkbox" checked={input.autoCompensateDetectionDuration === true} onChange={event => setInput({...input, autoCompensateDetectionDuration:event.target.checked})} />検知継続時間の自動補正</label>
        <small data-help>新規設定はON。以前の保存設定はOFFとして読み込み、明示的にONにした場合だけ加算します。</small><small data-help>APIやBluetoothの再生遅延・実際の検知所要時間を測定する補正ではありません。</small>
        <button onClick={() => {
          try {
            const saved = savedMode();
            if (!saved) { setSaveMessage('この動画・機種の保存設定はありません'); return; }
            modeDrafts.current.delete(draftKey(input.videoId, input.service, detectionMode)); setInput(saved.input); setRetain(saved.retainMic); setRetainMic(saved.retainMic); setSaveMessage('設定を復元しました。次の準備から適用します');
          } catch (error) { setSaveMessage(`復元できません: ${String(error)}`); }
        }}>この動画・機種の設定を復元</button>
        <button onClick={previewAudioSettings}>この音検知設定をすべての曲に適用</button>
        <small data-help>一括適用は音量しきい値・検知継続時間だけです。曲ごとの歌い始め位置、補正値、自動補正ON/OFFなどは変更しません。</small>
        <p data-help>検知待機は新規設定で30分。保存済みの期限を優先します。現在: {(input.armedTimeoutMs ?? settings.defaultArmedTimeoutMs) / 1000}秒（変更は開発者向け設定）。</p>
        </div></details>
      </fieldset>{audioPlan && <div className="import-preview" role="alertdialog" aria-modal="false" aria-labelledby="audio-apply-title" aria-describedby="audio-apply-description" aria-busy={applyingAudio}>
        <h2 id="audio-apply-title">音検知設定の全曲一括適用</h2>
        <div id="audio-apply-description"><p>対象: {detectionModeLabels[audioPlan.detectionMode!]} / {audioPlan.songCount}曲・{audioPlan.profileCount}件。DAM {audioPlan.serviceCounts.DAM}件、JOYSOUND {audioPlan.serviceCounts.JOYSOUND}件、HOME {audioPlan.serviceCounts.HOME}件。新規作成 {audioPlan.createdCount}件。対象は曲・機種・選択モードの組み合わせです。他のモードは変更しません。</p>
        <p>上書き項目: 音量しきい値 {audioPlan.values.threshold}、検知継続時間 {audioPlan.values.durationMs}ms。</p>
        <p>この2項目だけを上書きして適用しますか？ 開始位置・補正・自動補正ON/OFFは保持します。</p></div>
        <div className="actions"><button autoFocus disabled={applyingAudio} onClick={() => { setAudioPlan(undefined); setSaveMessage('一括適用をキャンセルしました'); }}>キャンセル</button><button disabled={applyingAudio} onClick={() => { void applyAudioSettings(); }}>{applyingAudio ? '適用中…' : '適用'}</button></div>
      </div>}<p role="status" className="save-status">{saveMessage}</p><button aria-controls="calibration-panel" onClick={()=>openPanel('calibration-panel')}>しきい値を測定・提案</button><CloseSettingsButton onClose={() => setAudioExpanded(false)} /></ExplanationScope></div></details>
      <div className="service-picker" hidden={playbackControls}><fieldset disabled={active}>
        <label>カラオケ機種・利用環境<select value={input.service} onChange={event => {
          const service = event.target.value as Service;
          const song = library.songs.find(item => item.videoId === selectedVideoId);
          if (song) { void chooseSong(song, service); return; }
          try {
            const profile = selectDetectionProfile(loadSyncProfile(localStorage, input.videoId, service, 4), input.videoId, service, detectionMode, mode);
            modeDrafts.current.clear();
            setInput(profile.input); setRetain(profile.retainMic); setRetainMic(profile.retainMic); setSaveMessage(`${environmentLabels[service]}の保存設定または初期値を読み込みました。未保存の編集は引き継ぎません`);
          } catch (error) { setSaveMessage(String(error)); }
        }}><option value="DAM">DAM</option><option value="JOYSOUND">JOYSOUND</option><option value="HOME">自宅テスト（PC＋スピーカー）</option></select></label>
      </fieldset></div>
    <section className="session-card" hidden={compactPlayback && !playbackNeedsAttention} aria-labelledby="session-heading"><h2 id="session-heading" className="sr-only">セッション操作</h2>
      <div role="status" aria-live="polite"><strong>{state.phase === 'armed' ? '音検知待機中（'+triggerLabels[selectedTrigger(input)]+'）' : `${phaseLabels[state.phase]} / ${detectionModeLabels[detectionMode]}`}</strong><p>{state.message}</p></div>
      {(previewState.busy || previewState.phase === 'error') && <p role={previewState.phase === 'error' ? 'alert' : 'status'}>開始位置確認: {previewState.message}</p>}
      {measurement.busy && <p role="status">測定モード: {measurement.message}（すべて停止で中断）</p>}
      {measurement.phase==='error' && <p role="alert">{measurement.message}。測定パネルで確認してください。</p>}
      {state.phase==='error'&&<YouTubeErrorHelp message={state.message} videoId={controller.exportTrials().trials.at(-1)?.input.videoId??input.videoId}/>}
      {state.resourceWarning && <p role="alert">{state.resourceWarning}</p>}
      <div className="session-actions">
        <button id="detection-start" className="primary prepare" hidden={playbackControls} disabled={active} onClick={startDetection}>検知を開始</button>
        <button className="stop" hidden={playbackControls} onClick={stopSession}>すべてを停止</button>
        {showPlaybackActions && state.phase !== 'paused' && <button hidden={compactPlayback} disabled={!['waiting', 'starting', 'buffering', 'playing'].includes(state.phase)} onClick={() => { void controller.pause(); }}>一時停止</button>}
        {state.phase === 'paused' && <button disabled={state.phase !== 'paused' || state.message === '一時停止を確認中'} onClick={() => controller.resume()}>再生</button>}
        {state.phase==='micReady' && <button className="primary" onClick={() => prepareSession(() => controller.retryMicrophone())}>マイクを起動して検知開始</button>}
        {state.canRecoverAcquisition && <button onClick={() => { void controller.recoverPendingAcquisition(); }}>未完了の取得を切り離して復旧</button>}
      </div>
      {state.canRecoverAcquisition && <p>この操作はブラウザの取得要求を取り消しません。旧要求の結果は隔離して回収し、新しい準備を可能にします。復旧回数には上限があります。</p>}
    </section>
      <VolumeMeter meter={meter} threshold={input.threshold} />
      <section id="playback-area" tabIndex={-1} className="player-card" aria-label="YouTubeプレイヤー">
        <div id="youtube-host" className="player-host" />
        {compactPlayback && state.phase === 'buffering' && <p role="status">動画を読み込み中…</p>}
        <PlaybackTime controller={controller} phase={state.phase} stopAction={playbackControls ? <button className="stop" onClick={stopSession}>すべてを停止</button> : undefined} />
        <p className="player-hint" hidden={playbackControls || previewState.busy}>{input.playbackMode === 'preplay' ? '準備 → 事前手動再生待ち → YouTube内の▶をタップ' : '従来方式：準備・検知待機中はYouTubeを操作しないでください'}</p>
      </section>
      {saveMessage && <p role="status" className="save-status">{saveMessage}</p>}
      <section className="live-adjustment" hidden={!showLiveAdjustmentControls} aria-label="歌唱中の位置調整">
        <h2>歌唱中の位置調整</h2>
        <div className="live-primary-actions">
        <button disabled={state.phase!=='playing'} onClick={()=>{
          try {const position=controller.playbackPosition();if(position===undefined)return;const next=captureStartPosition(input,position,result?.id === `${trialSnapshot.runId}:${state.generation}` ? result : undefined);if(saveCurrentSettings(next)){setInput(next);setSaveMessage('今合ってる: 現在の動画位置を次回トリガー時の開始位置として保存しました。次回準備から反映します');}}catch(error){setSaveMessage(String(error));}
        }}>今合ってる（現在位置を保存）</button>
        <button disabled={!recommendation?.remainingMs||switchingSong||measurement.busy||previewState.busy||applyingAudio||!!audioPlan||(!state.canPrepare&&state.phase!=='playing')} onClick={adoptResult}>今回の調整を次回用に保存</button>
        </div>
        <details id="live-fine-controls"><summary>細かな位置調整（今回 {state.liveAdjustmentMs ?? 0}ms）</summary>
        <div className="actions live-fine">{[-1000,-100,-50,50,100,1000].map(ms=><button key={ms} disabled={state.phase!=='playing'} onClick={()=>controller.adjustLive(ms)}>{ms>0?'＋':'−'}{Math.abs(ms)/1000}秒</button>)}</div>
        <div className="actions live-coarse" aria-label="5秒単位の調整">{[-5000,5000].map(ms=><button key={ms} disabled={state.phase!=='playing'} onClick={()=>controller.adjustLive(ms)}>{ms>0?'＋':'−'}5秒</button>)}</div>
        <button className="reset-live" disabled={state.phase !== 'playing' || !state.liveAdjustmentMs} onClick={() => controller.resetLiveAdjustment()}>今回の補正を0秒に戻す</button>
        <small data-help>現在位置から今回の補正合計を逆向きに取り消します。動画端では取り消せた要求量だけ合計から引き、保存済み設定は変更しません。</small>
        <p>今回の移動要求合計: {state.liveAdjustmentMs??0}ms（実移動・発音精度は未保証）</p>

        <small data-help>＋は先へ、−は戻す。seek要求だけを行います。</small><small>途切れ・再バッファリングは実機で確認してください。</small>
        </details>
      </section>
      <nav className="tool-links" aria-label="その他の操作">
        <button aria-controls="song-picker" onClick={()=>openPanel('song-picker')}>曲を選ぶ</button>
        <button aria-controls="advanced-settings" onClick={() => openPanel('advanced-settings')}>その他の設定</button>
        <button aria-controls="song-management" onClick={() => openPanel('song-management')}>曲管理</button>
      </nav>
      <details id="correction-panel" className="correction-card" aria-labelledby="correction-heading">
        <summary><h2 id="correction-heading">実効開始位置の調整</h2><output aria-label="実効開始位置" className="effective-position">{effectiveDisplay}</output></summary>
        <div className="panel-body"><ExplanationScope label="実効開始位置の調整">
        <SingingPositionInput input={input} disabled={active} onChange={next => { if (!active) setInput(next); }} />
        <div className="tone-volume">
          <label htmlFor="preview-volume">確認音の音量</label>
          <div className="tone-volume-row"><span>小</span><input id="preview-volume" type="range" min="0" max="100" step="5" aria-valuetext={`${display.volumePercent}%`} value={display.volumePercent} disabled={previewState.busy} onChange={event => changeDisplay({ ...display, volumePercent: Number(event.target.value) })} /><span>大</span><output htmlFor="preview-volume">{display.volumePercent}%</output></div>
          <small data-help>旧設定は従来のゲインを保つ百分率へ換算します。移行値は小数になる場合があります。スライダーの操作は5%刻みです。</small>
          <small>アプリ内の相対音量です。端末音量・実際の音圧は保証しません。小さい音量から確認してください。</small>
          <button disabled={active} onClick={() => { void preview.testTone(); }}>確認音を試す</button>
        </div>
        <div className="preview-controls">
          <button className="preview-start" disabled={active || !Number.isFinite(triggerPosition(input)) || triggerPosition(input) < 0} onClick={() => { void preview.start(input.videoId, triggerPosition(input)); }}>ピー音で開始位置を確認</button>
          {previewState.phase === 'ready' && <button onClick={() => preview.play()}>プレビューを再生</button>}
          {previewState.busy && <button onClick={() => { void stopAll(); }}>プレビューを停止</button>}
        </div>
        {previewState.message && <p role="status" className="preview-status">{!previewState.busy && '直近の確認結果：'}{previewState.message}</p>}
        {previewState.positionSec !== undefined && <output className="preview-position" aria-label="プレビューの直近取得位置" aria-live="off">動画位置 {previewState.positionSec.toFixed(2)}秒 / 確認対象 {previewState.targetSec?.toFixed(2)}秒（参考値）</output>}
        <small data-help>補正前の歌い始め位置の2秒前から約2秒後まで確認します。動画の時刻通過を見て短い確認音を1回鳴らします。マイクや通常の検知は起動しません。</small><small data-help>確認音と動画音声の一致精度・Bluetoothの同一出力先は保証できません。</small>
        <StartPositionSummary input={input} showDetails={false} />
        <p data-help>再生時刻は取得値の間を最大0.25秒分補間します。0.01秒は表示の桁数で、測定精度・実際の発音時刻を保証しません。</p>
        <small data-help>＋は先へ／−は前へ</small>
        <fieldset disabled={active} className="correction-controls">
          {([5000, 1000, 100, 50, 10] as const).map(step => <div className="position-step" key={step}>
            <button aria-label={`開始位置を${step}ms戻す`} onClick={() => stepEffective(-step)}>−{step / 1000}秒</button>
            <span>{step}ms</span>
            <button aria-label={`開始位置を${step}ms進める`} onClick={() => stepEffective(step)}>＋{step / 1000}秒</button>
          </div>)}
        </fieldset>
        <button disabled={active || !input.startAdjustmentMs} onClick={() => { setInput(resetStartAdjustment(input)); setSaveMessage('主調整を0秒に戻しました。未保存です。「この設定を保存」で保存します。旧オフセット・比較補正は変更していません'); }}>補正を0秒に戻す</button>
        <button disabled={active} onClick={() => saveCurrentSettings()}>この開始位置設定を保存</button>
        <button className="primary correction-prepare" hidden={playbackControls} disabled={active} onClick={startDetection}>検知を開始</button>
        <p role="status" className="save-status">{saveMessage}</p>
        <small data-help>この操作は主調整だけを0にします。基準位置・旧オフセット・比較補正・検知時間の自動補正は維持します。</small>
        <p data-help>停止後に調整 → 次の検知準備・初回検知時に適用。基準モードでも有効。</p>
        <small>主調整: {input.startAdjustmentMs ?? 0}ms。10ms刻みは同期精度の保証ではありません。</small>
        <p data-help>表示は動画長制限前。負の位置は不足分だけ検知後に待機して0秒から再生。A固定待機とは加算し、動画長の上限は再生要求時に制限します。</p>
        <CloseSettingsButton />
        </ExplanationScope></div>
      </details>
      {result&&recommendation&&recommendation.remainingMs!==0&&result.dismissedTotalMs!==result.totalMs&&<section className="recommendation-card" hidden={!showLiveAdjustmentControls} aria-label="次回の同期調整の提案">
        <h3>次回の同期調整の提案</h3>
        <p>{library.songs.find(song=>song.videoId===result.input.videoId)?.title??result.input.videoId} / {environmentLabels[result.input.service]} / {triggerLabels[selectedTrigger(result.input)]}</p>
        <p>現在の保存設定: {(playbackPlan(savedForRecommendation!).userPositionMs/1000).toFixed(3)}秒（未保存の場合は試行開始時）</p>
        <p>今回の操作合計: {result.totalMs>=0?'＋':''}{(result.totalMs/1000).toFixed(3)}秒 / 未採用分: {recommendation.remainingMs>=0?'＋':''}{recommendation.remainingMs}ms</p>
        <strong>おすすめの開始位置: {(playbackPlan(recommendation.next).userPositionMs/1000).toFixed(3)}秒</strong>
        <p>今回の操作履歴から、次回は{Math.abs(recommendation.remainingMs)}ms{recommendation.remainingMs>0?'進める':'戻す'}候補です。実移動・次回の同期成功を保証しません。</p>
        <div className="actions"><button disabled={switchingSong||measurement.busy||previewState.busy||applyingAudio||!!audioPlan||(!state.canPrepare&&state.phase!=='playing')} onClick={adoptResult}>推奨値を適用・保存</button><button onClick={()=>{try{historyStatus.store?.dismiss(result.id);}catch(error){setHistoryError(String(error));}}}>今回は変更しない</button></div>
      </section>}

    </div>
    <div className="tools-area">
      <SongLibraryPanel store={libraryStatus.store} library={library} loadError={libraryStatus.error} selected={selectedVideoId}
        active={active} busy={switchingSong || measurement.busy || previewState.busy || !!audioPlan || applyingAudio} currentVideoId={input.videoId} initialProfiles={initialProfiles}
        onChanged={libraryChanged} onSelect={chooseSong} onRestored={() => { setSelectedVideoId(undefined); modeDrafts.current.clear(); setInput(defaultDetectionProfile('', input.service, 'vocal', mode).input); }} />
    <details id="advanced-settings" className="tool-panel"><summary>その他の設定</summary><div className="panel-body">
    <ChromeOpen />
    <CalibrationPanel blocked={previewState.busy} calibration={calibration} context={input.videoId+':'+input.service+':'+detectionMode} canAdopt={!active} onAdopt={value=>{
      const context=input.videoId+':'+input.service+':'+detectionMode;
      if(active || calibration.suggestion(context).value!==value) return;
      setInput(previous=>adoptThreshold(previous,value));
      controller.log.add(state.generation,'measurement.adopted',JSON.stringify({context,threshold:value}));
      setSaveMessage('提案しきい値を採用しました。次回準備から適用します。曲・利用環境へ保存してください');
    }} />
    <details className="audio-troubleshooting"><summary>音が出ない・音質がおかしい場合</summary><p>無音・音質低下時はすべて停止し、端末の出力先とマイク保持／解放設定を確認してください。Bluetooth出力先はWebから完全制御できません。</p></details>
    <CloseSettingsButton /></div></details>
    <details id="developer-settings" className="tool-panel"><summary>開発者向け設定を表示</summary><div className="panel-body"><ExplanationScope label="開発者向け設定・比較実験">
      <fieldset disabled={active}><legend>準備前に入力</legend>
        <label>再生方式<select value={input.playbackMode ?? 'legacy'} onChange={event => setInput({ ...input, playbackMode: event.target.value as SyncInput['playbackMode'] })}><option value="preplay">事前再生方式（推奨・iPhone向け）</option><option value="legacy">従来方式（事前再生なし・PC比較用）</option></select></label>

      </fieldset>
      <p>曲選択・機種変更時は未保存の編集を引き継ぎません。必要な調整は先に保存してください。</p>
      <p data-help>開始設定は「検知を開始」時に確定し、既存の再生方式に従って適用します。変更・動画切替は「すべて停止」後に行ってください。</p>
      <details><summary>基準位置と適用タイミングの内訳</summary>{(()=>{try{const plan=playbackPlan(input);return <dl><dt>YouTube基準位置（選択トリガー）</dt><dd>{(selectedTrigger(input)==='vocal'?input.vocalPositionSec??input.savedPositionSec:selectedTrigger(input)==='cue'?input.cuePositionSec??input.savedPositionSec:input.savedPositionSec).toFixed(3)}秒</dd><dt>主調整 / 旧オフセット / B</dt><dd>{input.startAdjustmentMs??0}ms / {input.offsetSec}秒 / {compensation.offsetMs}ms（Bは方式に従う）</dd><dt>安定化待機 / 負位置不足 / 比較A待機</dt><dd>{plan.stabilizationMs}ms / {plan.negativeWaitMs}ms / {plan.fixedWaitMs}ms</dd><dt>予定総待機 / 動画開始候補（動画長制限前）</dt><dd>{plan.waitMs}ms / {plan.seekSec.toFixed(3)}秒</dd><dt>直近試行の実適用位置（API要求値）</dt><dd>{(()=>{const trial=trialSnapshot.trials.at(-1);return trial?.input.videoId===input.videoId&&trial.environment===input.service&&selectedTrigger(trial.input)===selectedTrigger(input)&&trial.seekSec!==undefined?trial.seekSec.toFixed(3)+'秒（実発音未確認）':'未記録';})()}</dd></dl>;}catch{return <p>入力値を確認してください</p>;}})()}</details>
      <p data-help>正の補正は動画の先の位置から開始します。操作刻みは実際の同期精度を保証しません。</p>

      <p data-help>通常の位置調整はメイン画面で行ってください。折りたたんでも保存値・編集中の値は維持されます。</p>
      <fieldset disabled={active}><legend>停止中のみ変更可能</legend>
        <label>安定化待機（ms・比較用）<input type="number" min="0" max="60000" step="1" value={input.stabilizationWaitMs??0} onChange={event=>setInput({...input,stabilizationWaitMs:event.target.valueAsNumber})}/></label>
        <label className="check"><input type="checkbox" checked={input.preseekBeforeDetection??false} onChange={event=>setInput({...input,preseekBeforeDetection:event.target.checked})}/>目的位置から事前再生する（事前再生方式のみ・比較用・実機未検証）</label>
        <p data-help>比較設定をONにすると、補正後の開始候補から手動再生し、一時停止・位置確認後に検知待機します。OFFでは従来どおり0秒から準備します。目的位置の読み込み完了やBluetoothでの同期精度は保証しません。</p>
        <p data-help>初期値0ms・事前シーク無効。ばらつき低減は未確認です。安定化待機分だけ動画開始位置を進め、既存の比較A待機は従来どおり位置へ加算しません。</p><p>待機分の映像・歌唱冒頭を飛ばす可能性があります。</p>
        <label>同期補正方式<select value={compensation.mode} onChange={event => changeCompensation({ mode: event.target.value as Compensation['mode'] })}><option value="baseline">基準</option><option value="wait">A：固定待機</option><option value="position">B：位置補正</option><option value="combined">A＋B：組み合わせ</option></select></label>
        <label>A 固定待機（ms）<input type="number" min="0" max="60000" step="1" value={Number.isNaN(compensation.waitMs) ? '' : compensation.waitMs} onChange={event => changeCompensation({ waitMs: event.target.valueAsNumber })} /></label>
        <details className="tool-panel"><summary>互換設定：既存オフセットと追加比較B</summary><div className="panel-body">
        <label>既存オフセット（秒、開始位置へ加算）<input type="number" min="-30" max="30" step="0.05" value={Number.isNaN(input.offsetSec) ? '' : input.offsetSec} onChange={event => numeric('offsetSec', event.target.value)} /></label>
        <div className="actions"><button onClick={() => setInput({ ...input, offsetSec: adjustPosition(input.offsetSec, -1) })}>既存オフセット −0.05秒</button><button onClick={() => setInput({ ...input, offsetSec: adjustPosition(input.offsetSec, 1) })}>既存オフセット ＋0.05秒</button></div>
        <label>B 追加位置補正（ms、BまたはA＋B時のみ）<input type="number" min="-86400000" max="86400000" step="1" value={Number.isNaN(compensation.offsetMs) ? '' : compensation.offsetMs} onChange={event => changeCompensation({ offsetMs: event.target.valueAsNumber })} /></label>
        <div className="actions"><button aria-label="補正を50ms戻す" onClick={() => stepCompensation(-1)}>比較B −50ms</button><button aria-label="補正を50ms進める" onClick={() => stepCompensation(1)}>比較B ＋50ms</button></div>
        <p>過去データの位置計算を維持する設定です。通常の調整はメイン画面だけで行ってください。同じ補正をここにも重ねて入力しないでください。</p>
        <p data-help>計算結果は実効開始位置の調整欄の「補正後の再生開始位置」を確認してください。旧オフセットと有効Bも、既存の計算で一度だけ加算します。</p>
        </div></details>
        <label>検知待機期限（秒、継続時間とは別）<input type="number" min="1" max={settings.maxArmedTimeoutMs / 1000} value={(input.armedTimeoutMs ?? settings.defaultArmedTimeoutMs) / 1000} onChange={event => setInput({ ...input, armedTimeoutMs: event.target.valueAsNumber * 1000 })} /></label>
        <label>検知後のマイク資源<select value={retainMic ? 'retain' : 'release'} onChange={event => { const value = event.target.value === 'retain'; setRetain(value); setRetainMic(value); }}><option value="retain">保持（新規設定で推奨・検知は終了）</option><option value="release">解放（比較用）</option></select></label>

      </fieldset>
      <p data-help>期限は1〜1800秒の有限値です。保存済みの期限・マイク保持／解放を優先し、自動上書きしません。期限未指定は30分です。</p>
      <p data-help>保持は今回の実機結果に基づく推奨初期値です。すべてのiPhone・イヤホンに最適とは限りません。保持でも停止・期限切れ時には解放します。</p>
    </ExplanationScope>
    {mode === 'simulation' && <details className="tool-panel"><summary>模擬イベント操作</summary><div className="panel-body"><ExplanationScope label="模擬イベント操作">
      <p data-help>「模擬音を入力」→「模擬PLAYING」で検知成立と再生確認を別々に試せます。無音・停止・エラーも確認できます。</p>
      <div className="actions">
        <button disabled={state.phase !== 'armed'} onClick={() => simulation.tone()}>模擬持続音（最大2.2秒）</button>
        <button disabled={state.phase !== 'armed'} onClick={() => simulation.sample({ rms: 0.5, timeMs: performance.now() })}>模擬音を入力（1観測）</button>
        <button disabled={state.phase !== 'armed'} onClick={() => simulation.sample({ rms: 0, timeMs: performance.now() })}>模擬無音</button>
        <button disabled={!['starting', 'buffering'].includes(state.phase)} onClick={() => simulation.playerEvent('playing')}>模擬PLAYING</button>
        <button disabled={state.phase !== 'preplay'} onClick={() => simulation.playerEvent('playing')}>模擬事前手動再生</button>
        <button disabled={state.phase !== 'playing'} onClick={() => simulation.playerEvent('ended')}>模擬動画終了</button>
        <button disabled={state.phase !== 'starting'} onClick={() => simulation.playerEvent('blocked')}>模擬再生ブロック</button>
        <button disabled={active} onClick={() => { simulation.denyNext(); prepareSession(() => controller.prepare(input)); }}>模擬マイク拒否で準備</button>
      </div>
      <p>継続時間が0msより大きい場合、100ms以内の間隔で音の観測を継続する必要があります。0msなら1観測で検知します。</p>
    </ExplanationScope></div></details>}
    <details id="diagnostics-panel" className="tool-panel"><summary>診断ログ・JSON保存</summary><div className="panel-body"><ExplanationScope label="診断ログ">
      <p>単調時計の時刻（ms）。実際のイヤホン発音時刻ではありません。上限による破棄: {controller.log.dropped}件</p>
      <button onClick={() => {
        const blob = new Blob([JSON.stringify(diagnosticDocument({ mode, userAgent: navigator.userAgent, origin:window.location.origin, timeOriginMs:performance.timeOrigin, retainMic, input, dropped: controller.log.dropped, entries: logs, triggerTrials:controller.exportTrials(), liveResults:results }), null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a'); link.href = url; link.download = 'karaokesync-stage2a-log.json'; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }}>診断JSONを保存</button>
      <p data-help>直近30試行の準備時設定とAPI上の結果を保存します。API再生成功は実際のBluetooth発音・同期精度の確認ではありません。</p>
      <details><summary>API遅延の比較統計（現在の最大30試行）</summary><pre className="latency-summary">{JSON.stringify(latency,null,2)}</pre><p data-help>平均・母標準偏差・最小・最大・最大最小差。実発音時刻は含みません。</p></details>
      <label>保存した通常アプリ診断JSONを比較（最大20件・合計10MiB）<input type="file" multiple accept=".json,application/json" onChange={event=>{
        const files=Array.from(event.target.files??[]);event.target.value='';const request=++latencyImportId.current;setLatencyError('');setImportedLatency(undefined);
        void (async()=>{try{if(files.length>20||files.some(file=>file.size>5*1024*1024)||files.reduce((total,file)=>total+file.size,0)>10*1024*1024)throw new Error('20ファイル以内・各5MiB・合計10MiB以内です');const documents=await Promise.all(files.map(async file=>({name:file.name,data:JSON.parse(await file.text()) as unknown})));if(request===latencyImportId.current)setImportedLatency(aggregateSessionLogs(documents));}catch(error){if(request===latencyImportId.current)setLatencyError(String(error));}})();
      }}/></label>{latencyError&&<p role="alert">集計できません: {latencyError}</p>}{importedLatency&&<details open><summary>保存JSONの比較結果（API上のみ）</summary><pre className="latency-summary">{JSON.stringify(importedLatency,null,2)}</pre></details>}
      <details><summary>保持したリアルタイム補正結果（最大30件）</summary><pre className="latency-summary">{JSON.stringify(results,null,2)}</pre><p>次回推奨値の採用履歴は曲設定へ保存します。結果履歴は別キーで、曲バックアップには含みません。診断JSONには含みます。</p></details>
      <div className="logs"><table><caption>直近100件（JSON出力には保持中の全件）</caption><thead><tr><th>時刻</th><th>世代</th><th>イベント</th><th>詳細</th></tr></thead><tbody>{logs.slice(-100).map(entry => <tr key={entry.sequence}><td>{entry.timeMs.toFixed(1)}</td><td>{entry.generation}</td><td>{entry.event}</td><td>{entry.detail}</td></tr>)}</tbody></table></div>
    <CloseSettingsButton /></ExplanationScope></div></details>
        {!active && <p><a href={mode === 'real' ? `${import.meta.env.BASE_URL}?mode=simulation` : import.meta.env.BASE_URL}>{mode === 'real' ? '模擬モードへ切替' : '実接続モードへ切替'}</a>（画面設定とログはリセット）</p>}

    <CloseSettingsButton /></div></details>
    </div>
    {displayError && <p role="alert">{displayError}</p>}
  </main>;
}

