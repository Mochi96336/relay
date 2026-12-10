(() => {
  const STORAGE_KEY = 'relay.locale.v1';
  const DEFAULT_LOCALE = 'en';
  const SUPPORTED = new Set(['en', 'zh-Hant']);

  const messages = {
    en: {
      'people.connecting': 'Connecting…',
      'people.reconnecting': 'Reconnecting…',
      'people.online': '{count} online',
      'people.you': 'You',
      'people.renameTitle': 'Rename yourself',
      'update.message': 'Relay was updated. Reload this page to use the new version.',
      'update.reload': 'Reload',
      'update.localFile': 'The local audio file closes; choose it again after reloading.',
      'people.nicknameLabel': 'Your Relay nickname',
      'language.label': 'Language',
      'localFile.open': 'Open local audio file',
      'localFile.label': 'Local file',
      'localFile.from': "Local file · {name}'s phone",
      'localFile.untitled': 'Local song',
      'localFile.close': 'Close',
      'localFile.play': 'Play',
      'localFile.pause': 'Pause',
      'localFile.position': 'Position',
      'localFile.mix': 'Mix',
      'localFile.music': 'Song',
      'localFile.offset': 'Voice timing',
      'localFile.offsetEarlier': '{ms} ms earlier',
      'localFile.offsetLater': '{ms} ms later',
      'localFile.latency': 'Device delay of {ms} ms is already compensated.',
      'localFile.needsMic': 'Take Mic to play.',
      'localFile.micInOtherTab': 'Your Mic is on in another tab. Release it there to play this file.',
      'localFile.standbyNow': 'Up next · now playing: {title}',
      'localFile.roomSongPaused': 'Paused because the room song started.',
      'localFile.playFailed': 'This file cannot be played.',
      'localFile.blockedSong': 'Pause the YouTube song first.',
      'localFile.blockedDuet': 'Not available while a second Mic is in.',
      'localFile.closedForDuet': 'A second Mic joined, so the local song was closed.',
      'mic.label': 'Mic',
      'mic.take': 'Take Mic',
      'mic.release': 'Release Mic',
      'mic.cancel': 'Cancel',
      'mic.takeover': 'Take over Mic',
      'mic.takeoverPrompt': '{name}’s Mic stops when you take over.',
      'mic.takeoverPending': 'Taking over Mic…',
      'mic.startFailed': 'Could not start Mic.',
      'mic.takeoverChangedOwner': 'Mic moved to {name}.',
      'mic.takeoverChanged': 'The Mic changed.',
      'choir.invite': 'Take second Mic',
      'choir.takeOver': 'Take over second Mic',
      'choir.withdraw': 'Release second Mic',
      'choir.replaced': 'Another page took the second Mic. Mic off.',
      'choir.seatChanged': 'Someone else has the second Mic.',
      'choir.preparingMic': 'Opening the second microphone…',
      'choir.reconnectingMic': 'Second Mic reconnecting…',
      'choir.reopeningMic': 'Microphone stopped. Reopening…',
      'choir.recoveryTimedOut': 'Second Mic couldn’t reconnect. Mic off.',
      'choir.joinTimedOut': 'Second Mic didn’t connect. Mic off.',
      'choir.joinRefused': 'The room declined the second Mic request. Check who holds the Mic and try again.',
      'choir.captureTimedOut': 'The microphone didn’t open.',
      'choir.captureFailed': 'Second Mic disconnected. Check your microphone and join again.',
      'choir.followerLoading': 'Preparing local YouTube player…',
      'choir.followerTapPlay': 'Tap Play in the YouTube player if your browser requires it.',
      'choir.followerTapSound': 'The song is playing muted.',
      'choir.followerTapVideo': 'Still muted: tap the video itself to turn the sound on.',
      'choir.followerUnmute': 'Turn on song sound',
      'choir.followerRoomStale': 'Room clock unavailable; local playback paused.',
      'choir.followerVideoError': 'YouTube could not play this video on this device.',

      'song.label': 'Song',
      'song.change': 'Change song',
      'song.cancel': 'Cancel',
      'song.roomSong': 'Room song',
      'song.pastePlaceholder': 'Paste a YouTube link',
      'song.inputLabel': 'YouTube URL or video ID',
      'song.load': 'Load',
      'song.notLoaded': 'not loaded',
      'song.role.holder': 'Playing from this device',
      'song.role.preparing': 'Preparing on this device',
      'song.role.observer': 'Playing from another device',
      'song.role.empty': 'No song yet',
      'song.state.preparing': 'Getting ready',
      'song.state.ended': 'Ended',
      'song.state.playing': 'Playing',
      'song.state.paused': 'Paused',
      'song.state.buffering': 'Buffering',
      'song.state.ready': 'Ready',
      'song.buffered': '{percent}% buffered',
      'song.bufferUnknown': 'buffer --',
      'song.handoffPrepared': 'Room song is prepared on this device. Relay is waiting to switch playback safely.',
      'song.preparingHandoff': 'Preparing the room song for microphone handoff. Playback will not start until the server commits the switch.',
      'song.switchingHere': 'Switching room playback to this device…',
      'song.handoffCancelled': 'Room playback handoff was cancelled. Take the microphone again to retry.',
      'song.handoffComplete': 'Room playback handoff complete. This device now follows the shared song.',
      'song.handoffAutoplayRecovery': 'Playback moved here, but the browser paused audio. Tap Play once in the visible YouTube player.',
      'song.invalidVideo': 'invalid URL / video ID',
      'song.invalidVideoHelp': 'Paste a YouTube watch, youtu.be, Shorts, Live, Embed URL, or an 11-character video ID.',
      'song.autoplayBlocked': 'The browser blocked playback.',
      'song.playerError': 'YouTube player error {code}: {label}.',
      'song.error.invalidId': 'invalid video ID',
      'song.error.playback': 'playback error',
      'song.error.unavailable': 'video unavailable',
      'song.error.embedding': 'the owner does not allow embedding',
      'song.error.referer': 'the player could not identify this site',
      'song.error.other': 'error {code}',

      'voice.label': 'Voice',
      'voice.connecting': 'Connecting…',
      'voice.gettingReady': 'Getting ready…',
      'voice.keepSpeakerAudible': 'Keep the speaker audible.',
      'voice.songPreparing': 'Getting the song ready…',
      'voice.playbackMovingHere': 'Playback is moving to this device.',
      'voice.playbackChangingPhones': 'Playback is changing devices.',
      'voice.micFree': 'Mic is free',
      'voice.addSongToBegin': 'Take the mic, or add a song for backing.',
      'voice.startingYours': 'Starting your mic…',
      'voice.waitingFirstAudio': 'Waiting for the first audio frame from this device.',
      'voice.interruptedYours': 'Mic audio interrupted',
      'voice.mediaConnectedAudioStopped': 'Your voice isn’t reaching the room reliably.',
      'voice.audioNotArriving': 'Your voice isn’t reaching the room.',
      'voice.audioNotReachingRoom': 'Much of your voice isn’t reaching the room.',
      'voice.audioBehindLiveMix': 'Your voice arrives too late for the room.',
      'voice.networkDelayedDetail': 'Audio that arrives too late is skipped.',
      'voice.ready': 'Ready when you are',
      'voice.takeMicWhenReady': 'Take the mic when you want to sing.',
      'voice.reconnectingYours': 'Mic reconnecting…',
      'voice.holdingPlace': 'Relay is holding your place for a moment.',
      'voice.live': 'You’re live',
      'voice.timingRecovering': 'Timing needs checking; you can keep singing.',
      'voice.toRoom': 'Your voice is going to the room.',
      'voice.useSpeaker': 'Keep the sound playing aloud so Relay can hear the playback correctly.',
      'voice.startingOther': 'is starting the microphone…',
      'voice.interruptedOther': 'Mic audio interrupted',
      'voice.someone': 'Someone',
      'voice.reconnecting': 'Mic reconnecting…',
      'voice.singing': 'is singing',
      'voice.duetYours': 'You and {name}',
      'voice.duetPair': '{owner} and {partner}',
      'voice.duet.self.joined': 'Connecting your voice',
      'voice.duet.self.aligning': 'Aligning, keep singing along',
      'voice.duet.self.singing': 'Your voice is in the room',
      'voice.duet.owner.joined': '{name} joined as second Mic',
      'voice.duet.owner.aligning': '{name} joined · aligning',
      'voice.duet.owner.singing': 'Singing with {name}',
      'voice.micUnavailable': 'Microphone unavailable',
      'voice.httpsRequired': 'Open Relay over HTTPS so this device can use its microphone.',
      'voice.permissionRequired': 'Allow microphone access in your browser, then try again.',
      'voice.checkAccess': 'Check microphone access on this device, then try again.',

      'take.aria': 'Take recording',
      'take.record': 'Record',
      'take.stop': 'Stop',
      'take.finishing': 'Finishing take…',
      'take.last': 'Last take · {duration}',
      'take.lastReady': 'Last take',
      'take.download': 'Download WAV',

      'listen.adjust.ready': 'Sound is on by default after your first interaction.',
      'listen.buffering': 'Buffering…',

      'adjust.summary': 'Adjust',
      'adjust.done': 'Done',
      'adjust.voice': 'Voice',
      'adjust.voiceGainAria': 'Voice gain',
      'timing.label': 'Timing',
      'timing.realign': 'Realign',
      'roomSound.label': 'Room sound',
      'roomSound.scope': 'This device only',
      'roomSound.volume': 'Volume',
      'timing.aligning': 'Aligning…',
      'timing.unavailable': 'Unable to realign right now',
      'timing.pending.mixIdle': 'A value appears while the room song plays with the Mic on.',
      'timing.pending.robotPosition': 'A value appears once the Robot reports where its song is.',
      'timing.reconnecting': 'Reconnecting…',
      // One line per reason the server can refuse the action. A single
      // "unavailable" told the user it would not work while the payload
      // already said exactly why, and every recovery here is different.
      'timing.blocked.take-active': 'Stop the recording to realign',
      'timing.blocked.calibration-active': 'Aligning…',
      'timing.blocked.sources-not-connected': 'Connect the microphone and backing source to realign',
      'timing.blocked.sources-not-streaming': 'Waiting for audio from the microphone and backing source',
      'timing.blocked.robot-route-incomplete': 'The Robot audio route is down; restart it to realign',
      'timing.blocked.phone-not-playing': 'Play the song to realign',
      'timing.blocked.content-mapping-pending': 'Waiting for the Robot backing to settle…',

      'system.attention': 'System problem',
      'system.summary': 'System',
      'system.relay': 'Relay',
      'system.phones': 'People',
      'system.robot': 'Robot',
      'system.audio': 'Audio',
      'system.timing': 'Timing',
      'system.recording': 'Recording',
      'system.relayDetail': 'Room connection and lifecycle.',
      'system.phonesDetail': 'People and microphone state.',
      'system.robotDetail': 'Robot route state appears when System is opened.',
      'system.audioDetail': 'Room song and voice path.',
      'system.timingDetail': 'Performance alignment state.',
      'system.recordingDetail': 'Current and most recent Take state.',
      'system.connected': 'Connected',
      'system.reconnecting': 'Reconnecting',
      'system.people': '{count} {label}',
      'system.person': 'person',
      'system.peoplePlural': 'people',
      'system.needsAttention': 'Needs attention',
      'system.idle': 'Idle',
      'system.ok': 'OK',
      'system.live': 'Live',
      'system.starting': 'Starting',
      'system.recovering': 'Recovering',
      'system.ready': 'Ready',
      'system.unknown': 'Unknown',
      'system.timing.gettingReady': 'Getting ready',
      'system.timing.aligned': 'Aligned',
      'system.timing.recovering': 'Recovering',
      'system.timing.estimated': 'Estimated',
      'system.take.available': 'Available',
      'system.take.recording': 'Recording',
      'system.take.finishing': 'Finishing',
      'system.take.lastReady': 'Last take ready',
      'system.attention.backing-preparing': 'Backing audio is getting ready',
      'system.attention.robot-source-disconnected': 'Robot playback page not connected',
      'system.attention.robot-video-unplayable': 'Robot cannot play this video',
      'system.attention.mic-delayed': 'Mic audio is delayed',
      'system.attention.mic-intermittent': 'Mic audio has gaps',
      'system.attention.timing-calibrating': 'Measuring timing',
      'system.attention.audio-unavailable': 'Backing audio not arriving',
      'system.attention.robot-audio-unavailable': 'Robot backing audio not arriving',
      'system.attention.robot-route-invalid': 'Robot audio is on the wrong route',
      'system.attention.robot-player-unavailable': 'Robot playback status unavailable',
      'system.attention.song-clock-unavailable': 'Song progress not updating',
      'system.attention.mic-reconnecting': 'Mic reconnecting',
      'system.attention.mic-audio-stalled': 'Mic audio unstable',
      'system.attention.mic-input-clipping': 'Mic input is distorting',
      'system.attention.mic-too-loud': 'Mic is too loud',
      'system.attention.mic-too-quiet': 'Mic may be too quiet',
      'system.attention.mic-narrowband': 'Mic is narrowband (phone-call quality)',
      'system.attention.duet-unbalanced': 'The two Mics are far apart in volume',
      'system.attention.duet-secondary-quieter': 'Second Mic is much quieter than the main Mic',
      'system.attention.duet-secondary-louder': 'Second Mic is much louder than the main Mic',
      'system.issue.secondary': 'Second Mic: {title}',
      'system.attention.timing-recovering': 'Timing needs checking',
      'system.attention.timing-estimated': 'This recording uses estimated timing',
      'system.attention.timing-estimate': 'Timing uses an estimate',
      'system.attention.timing-clamped': 'Timing offset is beyond the alignable range',
      'system.attention.take-failed': 'Take failed',
    },

    'zh-Hant': {
      'people.connecting': '連線中…',
      'people.reconnecting': '重新連線中…',
      'people.online': '{count} 人在線',
      'people.you': '你',
      'people.renameTitle': '修改暱稱',
      'update.message': 'Relay 已更新，請重新載入此頁面以使用新版。',
      'update.reload': '重新載入',
      'update.localFile': '本機音檔會關閉，重新載入後要再選一次。',
      'people.nicknameLabel': '你的 Relay 暱稱',
      'language.label': '語言',
      'localFile.open': '打開本機音檔',
      'localFile.label': '本機音檔',
      'localFile.from': '本機音檔 · {name} 的手機',
      'localFile.untitled': '本機歌曲',
      'localFile.close': '關閉',
      'localFile.play': '播放',
      'localFile.pause': '暫停',
      'localFile.position': '播放位置',
      'localFile.mix': '混音',
      'localFile.music': '伴奏',
      'localFile.offset': '人聲對齊',
      'localFile.offsetEarlier': '提前 {ms} ms',
      'localFile.offsetLater': '延後 {ms} ms',
      'localFile.latency': '已自動補償裝置延遲 {ms} ms。',
      'localFile.needsMic': '拿 Mic 後才能播放。',
      'localFile.micInOtherTab': '你的 Mic 正在另一個分頁使用，在那邊放下 Mic 後才能播放這個檔案。',
      'localFile.standbyNow': '下一首 · 現在播放：{title}',
      'localFile.roomSongPaused': '房間的歌開始播放，已暫停。',
      'localFile.playFailed': '這個檔案無法播放。',
      'localFile.blockedSong': '先暫停 YouTube 歌曲。',
      'localFile.blockedDuet': '副 Mic 在場時不能用。',
      'localFile.closedForDuet': '副 Mic 已加入，本機伴奏已關閉。',
      'mic.label': 'Mic',
      'mic.take': '拿 Mic',
      'mic.release': '放 Mic',
      'mic.cancel': '取消',
      'mic.takeover': '接手 Mic',
      'mic.takeoverPrompt': '接手後，{name} 的 Mic 會停止。',
      'mic.takeoverPending': '正在接手 Mic…',
      'mic.startFailed': '無法啟動 Mic。',
      'mic.takeoverChangedOwner': 'Mic 已換成 {name}。',
      'mic.takeoverChanged': 'Mic 狀態已改變。',
      'choir.invite': '拿副 Mic',
      'choir.takeOver': '接手副 Mic',
      'choir.withdraw': '放副 Mic',
      'choir.replaced': '副 Mic 已由另一個頁面接手，已停止收音。',
      'choir.seatChanged': '副 Mic 已有人。',
      'choir.preparingMic': '正在開啟副 Mic…',
      'choir.reconnectingMic': '副 Mic 重新連線中…',
      'choir.reopeningMic': '麥克風中斷，重新開啟中…',
      'choir.recoveryTimedOut': '副 Mic 沒能重新連上，已停止收音。',
      'choir.joinTimedOut': '副 Mic 沒接上，已停止收音。',
      'choir.joinRefused': '房間未接受副 Mic 請求。請確認目前的主唱後再加入。',
      'choir.captureTimedOut': '麥克風沒有開啟。',
      'choir.captureFailed': '副 Mic 收不到聲音。請檢查麥克風後再加入。',
      'choir.followerLoading': '正在準備本地 YouTube 播放器…',
      'choir.followerTapPlay': '若瀏覽器要求操作，請在 YouTube 播放器內點播放。',
      'choir.followerTapSound': '歌曲正在靜音播放。',
      'choir.followerTapVideo': '還是靜音：請直接點影片畫面開啟聲音。',
      'choir.followerUnmute': '開啟歌曲聲音',
      'choir.followerRoomStale': '房間時間線失效，本地播放已暫停。',
      'choir.followerVideoError': '這台裝置無法播放該 YouTube 影片。',

      'song.label': '歌曲',
      'song.change': '換歌',
      'song.cancel': '取消',
      'song.roomSong': '房間歌曲',
      'song.pastePlaceholder': '貼上 YouTube 連結',
      'song.inputLabel': 'YouTube 網址或影片 ID',
      'song.load': '載入',
      'song.notLoaded': '尚未載入',
      'song.role.holder': '由這台裝置播放',
      'song.role.preparing': '正在這台裝置準備',
      'song.role.observer': '由另一台裝置播放',
      'song.role.empty': '還沒有歌曲',
      'song.state.preparing': '準備中',
      'song.state.ended': '已結束',
      'song.state.playing': '播放中',
      'song.state.paused': '已暫停',
      'song.state.buffering': '緩衝中',
      'song.state.ready': '就緒',
      'song.buffered': '已緩衝 {percent}%',
      'song.bufferUnknown': '緩衝 --',
      'song.handoffPrepared': '這台裝置已準備好歌曲，Relay 正在等待安全切換播放。',
      'song.preparingHandoff': '正在為 Mic 交接準備房間歌曲；伺服器確認切換前不會開始播放。',
      'song.switchingHere': '正在把房間播放切到這台裝置…',
      'song.handoffCancelled': '房間播放交接已取消；重新拿 Mic 即可再試一次。',
      'song.handoffComplete': '房間播放交接完成；這台裝置現在跟隨共用歌曲。',
      'song.handoffAutoplayRecovery': '播放已移到這台裝置，但瀏覽器暫停了音訊。請在 YouTube 播放器按一次播放。',
      'song.invalidVideo': '網址或影片 ID 無效',
      'song.invalidVideoHelp': '請貼上 YouTube watch、youtu.be、Shorts、Live、Embed 網址，或 11 字元影片 ID。',
      'song.autoplayBlocked': '瀏覽器擋住了播放。',
      'song.playerError': 'YouTube 播放器錯誤 {code}：{label}。',
      'song.error.invalidId': '影片 ID 無效',
      'song.error.playback': '播放失敗',
      'song.error.unavailable': '影片無法播放',
      'song.error.embedding': '影片擁有者不允許嵌入',
      'song.error.referer': '播放器無法辨識這個網站',
      'song.error.other': '錯誤 {code}',

      'voice.label': '人聲',
      'voice.connecting': '連線中…',
      'voice.gettingReady': '準備中…',
      'voice.keepSpeakerAudible': '請讓喇叭保持有聲。',
      'voice.songPreparing': '正在準備歌曲…',
      'voice.playbackMovingHere': '播放正在移到這台裝置。',
      'voice.playbackChangingPhones': '播放正在切換裝置。',
      'voice.micFree': 'Mic 目前空著',
      'voice.addSongToBegin': '可以直接拿 Mic，或加入歌曲作伴奏。',
      'voice.startingYours': '正在啟動你的 Mic…',
      'voice.waitingFirstAudio': '正在等這台裝置送出第一段音訊。',
      'voice.interruptedYours': 'Mic 音訊中斷',
      'voice.mediaConnectedAudioStopped': '你的聲音沒有穩定送到房間。',
      'voice.audioNotArriving': '你的聲音沒有送到房間。',
      'voice.audioNotReachingRoom': '你的聲音有很多沒有送到房間。',
      'voice.audioBehindLiveMix': '你的聲音仍在送達，但太晚了，房間聽不到。',
      'voice.networkDelayedDetail': '太晚到的聲音會被略過。',
      'voice.ready': '準備好了',
      'voice.takeMicWhenReady': '想唱時拿起 Mic。',
      'voice.reconnectingYours': 'Mic 重新連線中…',
      'voice.holdingPlace': 'Relay 會暫時保留你的 Mic。',
      'voice.live': '你正在唱',
      'voice.timingRecovering': '時間對齊尚待確認，你可以繼續唱。',
      'voice.toRoom': '你的聲音正在送到房間。',
      'voice.useSpeaker': '保持外放，Relay 才能正確聽到播放內容。',
      'voice.startingOther': '正在啟動麥克風…',
      'voice.interruptedOther': 'Mic 音訊中斷',
      'voice.someone': '有人',
      'voice.reconnecting': 'Mic 重新連線中…',
      'voice.singing': '正在唱',
      'voice.duetYours': '你和 {name} 一起唱',
      'voice.duetPair': '{owner} 和 {partner}',
      'voice.duet.self.joined': '正在連上你的聲音',
      'voice.duet.self.aligning': '正在時間對齊，請跟著唱',
      'voice.duet.self.singing': '你的聲音已加入房間',
      'voice.duet.owner.joined': '{name} 加入了副 Mic',
      'voice.duet.owner.aligning': '{name} 加入了 · 正在時間對齊',
      'voice.duet.owner.singing': '和 {name} 一起唱',
      'voice.micUnavailable': '麥克風無法使用',
      'voice.httpsRequired': '請用 HTTPS 開啟 Relay，這台裝置才能使用麥克風。',
      'voice.permissionRequired': '請允許瀏覽器使用麥克風後再試一次。',
      'voice.checkAccess': '請檢查這台裝置的麥克風權限後再試一次。',

      'take.aria': '錄音',
      'take.record': '錄音',
      'take.stop': '停止',
      'take.finishing': '正在完成錄音…',
      'take.last': '上一段錄音 · {duration}',
      'take.lastReady': '上一段錄音',
      'take.download': '下載 WAV',

      'listen.adjust.ready': '第一次操作頁面後，聲音預設開啟。',
      'listen.buffering': '緩衝中…',

      'adjust.summary': '調整',
      'adjust.done': '完成',
      'adjust.voice': '人聲',
      'adjust.voiceGainAria': '人聲增益',
      'timing.label': '時間對齊',
      'timing.realign': '重新對齊',
      'roomSound.label': '房間聲音',
      'roomSound.scope': '只影響這台裝置',
      'roomSound.volume': '音量',
      'timing.aligning': '對齊中…',
      'timing.unavailable': '目前無法重新對齊',
      'timing.pending.mixIdle': '開著 Mic 並播放房間歌曲時才會顯示數值。',
      'timing.pending.robotPosition': '等 Robot 回報歌曲位置後才會顯示數值。',
      'timing.reconnecting': '重新連線中…',
      'timing.blocked.take-active': '停止錄音後才能重新對齊',
      'timing.blocked.calibration-active': '對齊中…',
      'timing.blocked.sources-not-connected': '連接麥克風與伴奏來源後才能重新對齊',
      'timing.blocked.sources-not-streaming': '等待麥克風與伴奏來源送出聲音',
      'timing.blocked.robot-route-incomplete': 'Robot 音訊路由中斷，重啟後才能重新對齊',
      'timing.blocked.phone-not-playing': '播放歌曲後才能重新對齊',
      'timing.blocked.content-mapping-pending': '等待 Robot 伴奏穩定…',

      'system.attention': '系統異常',
      'system.summary': '系統',
      'system.relay': 'Relay',
      'system.phones': '參與者',
      'system.robot': 'Robot',
      'system.audio': '音訊',
      'system.timing': '時間對齊',
      'system.recording': '錄音',
      'system.relayDetail': '房間連線與目前狀態。',
      'system.phonesDetail': '參與者與麥克風狀態。',
      'system.robotDetail': '開啟系統後顯示 Robot route 狀態。',
      'system.audioDetail': '房間歌曲與人聲路徑。',
      'system.timingDetail': '演唱對齊狀態。',
      'system.recordingDetail': '目前與最近一次錄音狀態。',
      'system.connected': '已連線',
      'system.reconnecting': '重新連線中',
      'system.people': '{count} {label}',
      'system.person': '人',
      'system.peoplePlural': '人',
      'system.needsAttention': '需要處理',
      'system.idle': '待機',
      'system.ok': '正常',
      'system.live': '進行中',
      'system.starting': '啟動中',
      'system.recovering': '恢復中',
      'system.ready': '就緒',
      'system.unknown': '未知',
      'system.timing.gettingReady': '準備中',
      'system.timing.aligned': '已對齊',
      'system.timing.recovering': '恢復中',
      'system.timing.estimated': '使用估計',
      'system.take.available': '可使用',
      'system.take.recording': '錄音中',
      'system.take.finishing': '完成中',
      'system.take.lastReady': '上一段錄音已完成',
      'system.attention.backing-preparing': '伴奏正在準備中',
      'system.attention.robot-source-disconnected': 'Robot 播放端未連線',
      'system.attention.robot-video-unplayable': 'Robot 無法播放這支影片',
      'system.attention.mic-delayed': 'Mic 音訊延遲',
      'system.attention.mic-intermittent': 'Mic 音訊斷斷續續',
      'system.attention.timing-calibrating': '正在測量時間對齊',
      'system.attention.audio-unavailable': '尚未收到伴奏音訊',
      'system.attention.robot-audio-unavailable': '尚未收到 Robot 伴奏音訊',
      'system.attention.robot-route-invalid': 'Robot 音訊接錯路徑',
      'system.attention.robot-player-unavailable': '尚未取得 Robot 播放狀態',
      'system.attention.song-clock-unavailable': '歌曲進度未更新',
      'system.attention.mic-reconnecting': 'Mic 重新連線中',
      'system.attention.mic-audio-stalled': 'Mic 音訊不穩定',
      'system.attention.mic-input-clipping': 'Mic 輸入爆音',
      'system.attention.mic-too-loud': 'Mic 太大聲',
      'system.attention.mic-too-quiet': 'Mic 可能太小聲',
      'system.attention.mic-narrowband': 'Mic 是窄頻（電話音質）',
      'system.attention.duet-unbalanced': '兩支 Mic 音量差很多',
      'system.attention.duet-secondary-quieter': '副 Mic 比主 Mic 小聲很多',
      'system.attention.duet-secondary-louder': '副 Mic 比主 Mic 大聲很多',
      'system.issue.secondary': '副 Mic：{title}',
      'system.attention.timing-recovering': '時間對齊待確認',
      'system.attention.timing-estimated': '這段錄音使用估計的時間對齊',
      'system.attention.timing-estimate': '時間對齊目前使用估計',
      'system.attention.timing-clamped': '時間差超出可對齊範圍',
      'system.attention.take-failed': '錄音失敗',
    }
  };

  function normalizeLocale(value) {
    if (typeof value !== 'string') return null;
    const lower = value.trim().toLowerCase();
    if (lower === 'zh-hant' || lower === 'zh-tw' || lower === 'zh-hk' || lower.startsWith('zh-hant-')) return 'zh-Hant';
    if (lower === 'en' || lower.startsWith('en-')) return 'en';
    return null;
  }

  function initialLocale() {
    const stored = normalizeLocale(localStorage.getItem(STORAGE_KEY));
    if (stored) return stored;
    for (const language of navigator.languages ?? [navigator.language]) {
      const normalized = normalizeLocale(language);
      if (normalized) return normalized;
      if (typeof language === 'string' && language.toLowerCase().startsWith('zh')) return 'zh-Hant';
    }
    return DEFAULT_LOCALE;
  }

  let locale = initialLocale();

  function format(template, vars = {}) {
    return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, key) => (
      Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match
    ));
  }

  function registerMessages(bundle) {
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
      throw new TypeError('Relay i18n registration bundle must be an object');
    }
    const pending = [];
    const staged = new Map();

    for (const [requestedLocale, additions] of Object.entries(bundle)) {
      const normalized = normalizeLocale(requestedLocale);
      if (!normalized || !SUPPORTED.has(normalized)) {
        throw new RangeError(`Relay i18n locale is not supported: ${requestedLocale}`);
      }
      if (!additions || typeof additions !== 'object' || Array.isArray(additions)) {
        throw new TypeError(`Relay i18n locale table must be an object: ${requestedLocale}`);
      }
      const table = messages[normalized];

      for (const [key, template] of Object.entries(additions)) {
        if (typeof template !== 'string') {
          throw new TypeError(`Relay i18n template must be a string: ${normalized}:${key}`);
        }
        if (Object.prototype.hasOwnProperty.call(table, key)) {
          if (table[key] !== template) {
            throw new Error(`Relay i18n key already registered: ${normalized}:${key}`);
          }
          continue;
        }

        const stagedKey = `${normalized}\u0000${key}`;
        if (staged.has(stagedKey)) {
          if (staged.get(stagedKey) !== template) {
            throw new Error(`Relay i18n key already registered: ${normalized}:${key}`);
          }
          continue;
        }
        staged.set(stagedKey, template);
        pending.push({ table, key, template });
      }
    }

    if (pending.length === 0) return false;
    for (const { table, key, template } of pending) table[key] = template;
    applyStatic();
    return true;
  }

  function has(key) {
    return Object.prototype.hasOwnProperty.call(messages[locale] ?? {}, key)
      || Object.prototype.hasOwnProperty.call(messages[DEFAULT_LOCALE], key);
  }

  function t(key, vars = {}) {
    const table = messages[locale] ?? messages[DEFAULT_LOCALE];
    const fallback = messages[DEFAULT_LOCALE];
    const template = table[key] ?? fallback[key] ?? key;
    return format(template, vars);
  }

  function applyStatic(root = document) {
    root.querySelectorAll('[data-i18n]').forEach((node) => {
      node.textContent = t(node.dataset.i18n);
    });
    root.querySelectorAll('[data-i18n-placeholder]').forEach((node) => {
      node.setAttribute('placeholder', t(node.dataset.i18nPlaceholder));
    });
    root.querySelectorAll('[data-i18n-title]').forEach((node) => {
      node.setAttribute('title', t(node.dataset.i18nTitle));
    });
    root.querySelectorAll('[data-i18n-aria-label]').forEach((node) => {
      node.setAttribute('aria-label', t(node.dataset.i18nAriaLabel));
    });

    root.querySelectorAll('[data-relay-locale]').forEach((button) => {
      const active = button.dataset.relayLocale === locale;
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      button.dataset.active = active ? 'true' : 'false';
    });
  }

  function setLocale(nextLocale, { persist = true } = {}) {
    const normalized = normalizeLocale(nextLocale);
    if (!normalized || !SUPPORTED.has(normalized)) return false;
    const changed = normalized !== locale;
    locale = normalized;
    document.documentElement.lang = locale;
    if (persist) localStorage.setItem(STORAGE_KEY, locale);
    applyStatic();
    applyAdjustSummary();
    if (changed) {
      window.dispatchEvent(new CustomEvent('relay-locale-changed', { detail: { locale } }));
    }
    return true;
  }

  function applyAdjustSummary() {
    const panel = document.querySelector('.adjust-panel');
    const summary = panel?.querySelector(':scope > summary');
    if (!summary) return;
    summary.textContent = t(panel.open ? 'adjust.done' : 'adjust.summary');
  }

  function bindLocaleControls() {
    document.querySelectorAll('[data-relay-locale]').forEach((button) => {
      button.addEventListener('click', () => setLocale(button.dataset.relayLocale));
    });
    const adjustPanel = document.querySelector('.adjust-panel');
    adjustPanel?.addEventListener('toggle', applyAdjustSummary);
    applyAdjustSummary();
  }

  let mounted = false;
  /**
   * Puts the page's copy in the chosen language. The room page loads this
   * file in <head> and calls mount() inline right after its markup, so the
   * first paint is already translated; the markup's English used to show
   * until this file arrived from the network at the end of <body>.
   * `data-i18n-initial` is copy a runtime replaces later: translated once
   * here, never again (applyStatic would overwrite what the runtime wrote).
   */
  function mount() {
    if (mounted) return;
    mounted = true;
    document.querySelectorAll('[data-i18n-initial]').forEach((node) => {
      node.textContent = t(node.dataset.i18nInitial);
    });
    applyStatic();
    bindLocaleControls();
  }

  window.relayI18n = {
    t,
    getLocale: () => locale,
    has,
    setLocale,
    applyStatic,
    registerMessages,
    mount,
  };

  document.documentElement.lang = locale;
  // Loaded after the markup (other pages, fixtures): mount now. Loaded in
  // <head>: the page calls mount(); DOMContentLoaded is the backstop.
  if (document.readyState === 'loading' && !document.body) {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }
})();
