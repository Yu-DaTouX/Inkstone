const MB = 1024 * 1024
const VOICE_MODELS = [
  { id: 'base', tier: 'light', file: 'ggml-base.bin', approxBytes: 148 * MB, sha256: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe', approxMemoryMB: 400, minThreads: 2, minFreeMemoryMB: 1_000 },
  { id: 'small', tier: 'balanced', file: 'ggml-small.bin', approxBytes: 488 * MB, sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b', approxMemoryMB: 900, minThreads: 4, minFreeMemoryMB: 2500 },
  {
    id: 'large-v3-turbo-q5_0',
    tier: 'quality',
    file: 'ggml-large-v3-turbo-q5_0.bin',
    approxBytes: 574 * MB,
    sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
    approxMemoryMB: 1600,
    minThreads: 8,
    minFreeMemoryMB: 4_000
  },
  transcribeModel({
    id: 'sensevoice-small',
    name: 'SenseVoice Small',
    tier: 'light',
    repo: 'handy-computer/SenseVoiceSmall-gguf',
    revision: '4a08b8e900b38a977e32eb08d5d0697d6e72ba04',
    file: 'SenseVoiceSmall-Q8_0.gguf',
    bytes: 252_684_608,
    sha256: '6c759ee4c9748c9b3f7a5a60ca74f0f7e685fb9d45d1378fce7cfd62f59adf29',
    family: 'sensevoice',
    languages: ['zh', 'yue', 'en', 'ja', 'ko'],
    license: 'FunASR Model License 1.1',
    approxMemoryMB: 500,
    minThreads: 2,
    minFreeMemoryMB: 1_000
  }),
  transcribeModel({
    id: 'qwen3-asr-0.6b',
    name: 'Qwen3-ASR 0.6B',
    tier: 'quality',
    repo: 'handy-computer/Qwen3-ASR-0.6B-gguf',
    revision: 'e4e16599b900eb0cb36e524514756bb92eb092b7',
    file: 'Qwen3-ASR-0.6B-Q8_0.gguf',
    bytes: 850_423_456,
    sha256: 'f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8',
    family: 'qwen3-asr',
    languages: ['zh', 'en', 'yue', 'ar', 'de', 'fr', 'es', 'pt', 'id', 'it', 'ko', 'ru', 'th', 'vi', 'ja', 'tr', 'hi', 'ms', 'nl', 'sv', 'da', 'fi', 'pl', 'cs', 'fil', 'fa', 'el', 'ro', 'hu', 'mk'],
    license: 'Apache-2.0',
    approxMemoryMB: 1_400,
    minThreads: 4,
    minFreeMemoryMB: 2_500
  })
]

// 这两个模型跑在 transcribe.cpp 上，文件放共享目录；实测 FLEURS 中文 60 句字错率 6.0% / 5.1%，whisper base 20.4%
function transcribeModel(spec) {
  return { ...spec, engine: 'transcribe', approxBytes: spec.bytes, url: `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/${spec.file}` }
}
const VOICE_MODEL_BASE_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/'
const WHISPER_RELEASE_API = 'https://api.github.com/repos/ggml-org/whisper.cpp/releases/latest'
const WHISPER_RELEASES_API = 'https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=20'
const WHISPER_WINDOWS_ASSET = 'whisper-bin-x64.zip'
function recommendVoiceModel(hw, installed = new Set(), language = 'auto', transcribeAvailable = false) {
  const busyFactor = hw.cpuLoad !== null && hw.cpuLoad > 0.6 ? 0.5 : 1
  const effectiveThreads = Math.max(1, Math.floor(hw.threads * busyFactor))
  const fits = (spec) => effectiveThreads >= spec.minThreads && hw.freeMemoryMB >= spec.minFreeMemoryMB
  const whisper = VOICE_MODELS.filter((spec) => spec.engine !== 'transcribe')
  // SenseVoice 英文偶有重复字母等怪错，固定英文时仍推荐 whisper
  const sensevoice = voiceModelSpec('sensevoice-small')
  const best = transcribeAvailable && language !== 'en' && fits(sensevoice) ? sensevoice : [...whisper].reverse().find(fits) ?? whisper[0]
  return VOICE_MODELS.filter((spec) => transcribeAvailable || spec.engine !== 'transcribe').map((spec) => {
    const reasons = []
    if (effectiveThreads < spec.minThreads) reasons.push(`建议至少 ${spec.minThreads} 个可用 CPU 线程`)
    if (hw.freeMemoryMB < spec.minFreeMemoryMB) reasons.push(`建议至少 ${Math.round(spec.minFreeMemoryMB / 1024 * 10) / 10}GB 可用内存`)
    return {
      spec,
      recommended: spec.id === best.id,
      strain: reasons.length ? `${reasons.join('，')}；转写会比较慢` : null,
      installed: installed.has(spec.id)
    }
  })
}
function voiceModelSpec(id) {
  return VOICE_MODELS.find((spec) => spec.id === id)
}
const VOICE_MAX_SECONDS = 180
const VOICE_MAX_WAV_BYTES = VOICE_MAX_SECONDS * 16_000 * 2 + 1024
function parseWhisperOutput(stdout) {
  return stdout.split(/\r?\n/).map((line) => line.replace(/^\s*\[[^\]]*-->[^\]]*\]\s*/, '').trim()).filter((line) => line && !/^\[(BLANK_AUDIO|MUSIC|NOISE|SOUND|音乐|静音)[^\]]*\]$/i.test(line) && !/^\((?:music|silence)\)$/i.test(line)).join("\n").trim()
}
export {
  VOICE_MAX_SECONDS,
  VOICE_MAX_WAV_BYTES,
  VOICE_MODELS,
  VOICE_MODEL_BASE_URL,
  WHISPER_RELEASES_API,
  WHISPER_RELEASE_API,
  WHISPER_WINDOWS_ASSET,
  parseWhisperOutput,
  recommendVoiceModel,
  voiceModelSpec
}
