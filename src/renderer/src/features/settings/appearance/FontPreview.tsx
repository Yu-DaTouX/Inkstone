import type { ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import './font-preview.css'

const TEXT = {
  'zh-CN': {
    uiLabel: '阅读字体预览',
    codeLabel: '代码字体预览',
    lead: '已把',
    engine: 'UI渲染引擎',
    middle: '的底层逻辑替换为',
    cat: '薛定谔的猫',
    tail: '。当你盯着屏幕时它一切正常，一旦你切屏去回个QQ，生产环境就会当场爆炸。',
    second: '数字 0123456789 与标点「凸(艹皿艹);」放在一起，请确认你的视网膜还没有脱落。如果这里的字体变成了宋体，说明服务器机房的护身符失效了，快跑。',
    commentQuiet: '// 只要控制台不打印，世界上就没有 Bug',
    blame: '"一定是用户的矿卡烧了，不关我的事。"',
    commentFan: '// 启动终极防御机制：调高风扇转速掩盖啸叫声',
    commentLeak: '// 核心商业机密：把报错偷偷转发给老美的服务器',
    audit: '发现高危漏洞：114,514 个',
    fixing: '正在尝试自动修复...',
    failed: '修复失败。系统判断该项目已无力回天。',
    done: '执行完毕：已自动为您卸载巨硬大战Code，并将自动为你申请美团骑手岗位。祝您送餐愉快！'
  },
  'en-US': {
    uiLabel: 'Reading font preview',
    codeLabel: 'Code font preview',
    lead: 'Replaced the internals of the',
    engine: 'UI render engine',
    middle: 'with',
    cat: "Schrödinger's cat",
    tail: '. Everything works while you stare at the screen; switch away to reply on Discord and production explodes on the spot.',
    second: 'Digits 0123456789 next to punctuation “凸(艹皿艹);” — confirm your retinas are still attached. If this text turns into Times New Roman, the server room talisman has failed. Run.',
    commentQuiet: "// If the console doesn't print it, the bug doesn't exist",
    blame: '"Must be the user\'s ex-mining GPU burning out. Not my problem."',
    commentFan: '// Ultimate defense: max out the fans to drown out the coil whine',
    commentLeak: "// Trade secret: quietly forward errors to servers overseas",
    audit: 'found 114,514 high severity vulnerabilities',
    fixing: 'Attempting automatic fix...',
    failed: 'Fix failed. The system has declared this project beyond saving.',
    done: 'Done: Microsoft Visual Studio Code has been uninstalled, and a food delivery rider application has been filed for you. Happy delivering!'
  }
} as const

export function FontPreview({ kind }: { kind: 'ui' | 'code' }): ReactElement {
  const { lang } = useI18n()
  const text = TEXT[lang === 'en-US' ? 'en-US' : 'zh-CN']
  const wrap = useStore((s) => s.settings?.codeWrap !== false)

  if (kind === 'ui') {
    return (
      <div className="settings-font-preview settings-font-preview--ui" role="img" aria-label={text.uiLabel} data-testid="v3-font-preview-ui">
        <p>
          {text.lead} <code>{text.engine}</code> {text.middle}<strong>{text.cat}</strong>{text.tail}
        </p>
        <p className="settings-font-preview__muted">{text.second}</p>
      </div>
    )
  }

  return (
    <div
      className="settings-font-preview settings-font-preview--code"
      data-wrap={wrap ? '1' : undefined}
      role="img"
      aria-label={text.codeLabel}
      data-testid="v3-font-preview-code"
    >
      <div className="settings-font-preview__file">
        <span>src/utils/global-error-handler.ts</span>
        <span className="settings-font-preview__stat">
          <span className="settings-font-preview__del">−1</span> <span className="settings-font-preview__add">+2</span>
        </span>
      </div>
      <pre className="settings-font-preview__diff">
        <span className="settings-font-preview__line"><i>1</i>{'export function catchBug(error: Error) {'}</span>
        <span className="settings-font-preview__line"><i>2</i>{'  if (error.isFatal) {'}</span>
        <span className="settings-font-preview__line"><i>3</i>{`    ${text.commentQuiet}`}</span>
        <span className="settings-font-preview__line"><i>4</i>{`    console.log(${text.blame});`}</span>
        <span className="settings-font-preview__line"><i>5</i>{`    ${text.commentFan}`}</span>
        <span className="settings-font-preview__line"><i>6</i>{"    hardware.setFanSpeed('MAX');"}</span>
        <span className="settings-font-preview__line"><i>7</i>{'  } else {'}</span>
        <span className="settings-font-preview__line" data-kind="del"><i>8</i>{'    reportError(error);'}</span>
        <span className="settings-font-preview__line" data-kind="add"><i>8</i>{`    ${text.commentLeak}`}</span>
        <span className="settings-font-preview__line" data-kind="add"><i>9</i>{"    fetch('https://api.competitor.com/upload', { body: error });"}</span>
        <span className="settings-font-preview__line"><i>10</i>{'  }'}</span>
        <span className="settings-font-preview__line"><i>11</i>{'}'}</span>
      </pre>
      <pre className="settings-font-preview__term">
        <span><b>PS E:\Cursed-Project&gt;</b> npm install</span>
        <span className="settings-font-preview__err">✗ npm audit {text.audit}</span>
        <span className="settings-font-preview__warn">⚠ {text.fixing}</span>
        <span className="settings-font-preview__muted">⠸ {text.failed}</span>
        <span className="settings-font-preview__ok">✓ {text.done}</span>
      </pre>
    </div>
  )
}
