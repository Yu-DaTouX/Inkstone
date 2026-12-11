import { useEffect, useState } from 'react'
import { Keyboard, Platform } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

export function useBottomInset(): number {
  const { bottom } = useSafeAreaInsets()
  const [keyboard, setKeyboard] = useState(() => Keyboard.isVisible())
  useEffect(() => {
    // iOS 的 Did 事件在键盘动画结束后才到，输入栏会先空出一截再跳；安卓没有 Will 事件
    const ios = Platform.OS === 'ios'
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', () => setKeyboard(true))
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setKeyboard(false))
    return () => { show.remove(); hide.remove() }
  }, [])
  return keyboard ? 0 : bottom
}
