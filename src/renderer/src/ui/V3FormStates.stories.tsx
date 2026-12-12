import type { Meta, StoryObj } from '@storybook/react-vite'
import { matrixParameters } from './story-matrix'
import {
  Checkbox,
  CheckboxGroup,
  ListBoxItem,
  Radio,
  RadioGroup,
  SearchField,
  SegmentedControl,
  Select,
  Switch,
  TextArea,
  TextField
} from './index'

const meta = {
  title: 'v3/表单状态',
  parameters: { layout: 'padded' }
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

export const TextFieldStates: Story = {
  name: 'TextField · 默认 / 禁用 / 必填 / 只读 / 错误',
  parameters: matrixParameters(['TextField'], ['default', 'hover', 'focus', 'disabled', 'invalid', 'required', 'readonly'], ['hover', 'focus']),
  render: () => (
    <div style={{ display: 'grid', gap: 'var(--s-16)', maxWidth: 360 }}>
      <TextField label="会话标题" placeholder="未命名会话" description="改名只影响本地记录。" />
      <TextField label="模型 ID" defaultValue="commandcode/deepseek/deepseek-v4.1-flash" isDisabled />
      <TextField label="工作目录" isInvalid isRequired defaultValue="E:/work/old" errorMessage="路径不存在。" />
      <TextField label="会话 ID" defaultValue="sess_9f2c" isReadOnly description="只读字段仍可聚焦选中文本。" />
    </div>
  )
}

export const TextAreaStates: Story = {
  name: 'TextArea · 默认 / 禁用 / 只读 / 错误',
  parameters: matrixParameters(['TextArea'], ['default', 'focus', 'disabled', 'invalid', 'readonly'], ['focus']),
  render: () => (
    <div style={{ display: 'grid', gap: 'var(--s-16)', maxWidth: 360 }}>
      <TextArea label="补充说明" placeholder="随内容增高" rows={3} />
      <TextArea label="固定内容" defaultValue="只读的多行文本。" isReadOnly />
      <TextArea label="被禁用的说明" defaultValue="不可编辑。" isDisabled />
      <TextArea label="提交信息" isInvalid errorMessage="提交信息不能为空。" />
    </div>
  )
}

export const SearchFieldStates: Story = {
  name: 'SearchField · 默认 / 空值 / 禁用 / 错误',
  parameters: matrixParameters(['SearchField'], ['default', 'focus', 'disabled', 'invalid', 'empty'], ['focus']),
  render: () => (
    <div style={{ display: 'grid', gap: 'var(--s-16)', maxWidth: 360 }}>
      <SearchField label="搜索会话" placeholder="输入标题或路径" />
      <SearchField label="空值" placeholder="还没有输入" />
      <SearchField label="禁用" defaultValue="已归档" isDisabled />
      <SearchField label="错误" isInvalid errorMessage="搜索词太短。" />
    </div>
  )
}

export const CheckboxStates: Story = {
  name: 'Checkbox / CheckboxGroup · 选中 / 半选 / 错误',
  parameters: matrixParameters(
    ['Checkbox', 'CheckboxGroup'],
    ['default', 'selected', 'indeterminate', 'focus', 'disabled', 'invalid'],
    ['focus']
  ),
  render: () => (
    <div style={{ display: 'grid', gap: 'var(--s-16)', maxWidth: 360 }}>
      <div style={{ display: 'grid', gap: 'var(--s-8)' }}>
        <Checkbox>默认</Checkbox>
        <Checkbox defaultSelected>已选</Checkbox>
        <Checkbox isIndeterminate>半选</Checkbox>
        <Checkbox isDisabled>禁用</Checkbox>
        <Checkbox isDisabled defaultSelected>
          禁用且已选
        </Checkbox>
      </div>
      <CheckboxGroup label="工具权限" isInvalid errorMessage="至少选择一项。">
        <Checkbox value="read">读取文件</Checkbox>
        <Checkbox value="write">写入文件</Checkbox>
      </CheckboxGroup>
      <CheckboxGroup label="禁用的组" isDisabled>
        <Checkbox value="one">选项一</Checkbox>
        <Checkbox value="two">选项二</Checkbox>
      </CheckboxGroup>
    </div>
  )
}

export const SwitchStates: Story = {
  name: 'Switch · 开 / 关 / 禁用',
  parameters: matrixParameters(['Switch'], ['default', 'selected', 'focus', 'disabled'], ['focus']),
  render: () => (
    <div style={{ display: 'grid', gap: 'var(--s-8)', maxWidth: 360 }}>
      <Switch>前台运行</Switch>
      <Switch defaultSelected>等待时播放提示音</Switch>
      <Switch isDisabled>禁用（关闭）</Switch>
      <Switch isDisabled defaultSelected>
        禁用（开启）
      </Switch>
    </div>
  )
}

export const SegmentedControlStates: Story = {
  name: 'SegmentedControl · 分段切换',
  parameters: matrixParameters(['SegmentedControl'], ['default', 'selected', 'disabled'], []),
  render: () => (
    <div style={{ display: 'grid', gap: 'var(--s-12)', justifyItems: 'start' }}>
      <SegmentedControl label="范围" value="7d" options={[{ value: '24h', label: '24 小时' }, { value: '7d', label: '7 天' }, { value: '30d', label: '30 天' }]} onChange={() => undefined} />
      <SegmentedControl label="范围（禁用）" value="24h" isDisabled options={[{ value: '24h', label: '24 小时' }, { value: '7d', label: '7 天' }]} onChange={() => undefined} />
      <SegmentedControl label="视图" value="list" options={[{ value: 'list', label: '列表' }, { value: 'grid', label: '网格', disabled: true }]} onChange={() => undefined} />
      <SegmentedControl label="项目" variant="plain" value="a" options={[{ value: 'a', label: '砚' }, { value: 'b', label: '官网' }, { value: 'c', label: '移动端' }]} onChange={() => undefined} />
      <SegmentedControl label="范围" showLabel value="7d" options={[{ value: '24h', label: '24 小时' }, { value: '7d', label: '7 天' }]} onChange={() => undefined} />
    </div>
  )
}

export const RadioStates: Story = {
  name: 'Radio / RadioGroup · 选中 / 错误 / 禁用',
  parameters: matrixParameters(['Radio', 'RadioGroup'], ['default', 'selected', 'focus', 'disabled', 'invalid'], ['focus']),
  render: () => (
    <div style={{ display: 'grid', gap: 'var(--s-16)', maxWidth: 360 }}>
      <RadioGroup label="思考档" defaultValue="balanced">
        <Radio value="fast">快速</Radio>
        <Radio value="balanced">均衡</Radio>
        <Radio value="deep" isDisabled>
          深入（禁用）
        </Radio>
      </RadioGroup>
      <RadioGroup label="优先级" isInvalid errorMessage="请选择一个优先级。">
        <Radio value="low">低</Radio>
        <Radio value="high">高</Radio>
      </RadioGroup>
      <RadioGroup label="禁用的组" isDisabled defaultValue="a">
        <Radio value="a">甲</Radio>
        <Radio value="b">乙</Radio>
      </RadioGroup>
    </div>
  )
}

export const SelectStates: Story = {
  name: 'Select · 默认 / 占位 / 禁用 / 必填 / 错误',
  parameters: matrixParameters(['Select'], ['default', 'open', 'focus', 'disabled', 'invalid', 'required'], ['open', 'focus']),
  render: () => (
    <div style={{ display: 'grid', gap: 'var(--s-16)', maxWidth: 360 }}>
      <Select label="思考档" placeholder="请选择" defaultSelectedKey="balanced">
        <ListBoxItem id="fast">快速</ListBoxItem>
        <ListBoxItem id="balanced">均衡</ListBoxItem>
        <ListBoxItem id="deep">深入</ListBoxItem>
      </Select>
      <Select label="未选择" placeholder="占位文字">
        <ListBoxItem id="one">选项一</ListBoxItem>
        <ListBoxItem id="two">选项二</ListBoxItem>
      </Select>
      <Select label="禁用" isDisabled placeholder="不可选">
        <ListBoxItem id="one">选项一</ListBoxItem>
      </Select>
      <Select label="必填" isRequired placeholder="必填项" isInvalid errorMessage="请选择一项。">
        <ListBoxItem id="one">选项一</ListBoxItem>
        <ListBoxItem id="two">选项二</ListBoxItem>
      </Select>
    </div>
  )
}

export const CustomFieldComposition: Story = {
  name: '自定义组合 · Label / Input / Text / FieldError',
  parameters: matrixParameters(
    ['TextField', 'Label', 'Input', 'Text', 'FieldError'],
    ['default', 'focus', 'disabled', 'invalid', 'visible'],
    ['focus']
  ),
  render: () => (
    <div style={{ display: 'grid', gap: 'var(--s-16)', maxWidth: 360 }}>
      <TextField name="custom-title" label="自定义标题字段" placeholder="用构建块自己拼" description="描述与错误都由调用方放位。" />
      <TextField name="custom-invalid" isInvalid isRequired label="必填且错误" defaultValue="" errorMessage="标题不能为空。" />
      <TextField name="custom-disabled" isDisabled label="禁用字段" defaultValue="只读的原始值" />
    </div>
  )
}
