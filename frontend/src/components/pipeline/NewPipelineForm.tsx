import { useState, type FormEvent } from 'react'
import { templatesApi } from '../../api/admin'
import { pipelineApi } from '../../api/pipelines'
import { useCatalog } from '../../hooks/useCatalog'
import { useConfigurationDraftStore } from '../../stores/configurationDraftStore'
import type { Pipeline } from '../../types/pipeline'
import { workspaceError } from '../../utils/workspace'
import { useDraftMutationFence } from '../environment/useDraftMutationFence'
import { Actions, Field, FormError, Select, TextInput } from '../ui/form'

function stageNames(schema: unknown): string[] {
  if (!schema || typeof schema !== 'object' || !('stages' in schema) || !Array.isArray(schema.stages)) {
    return []
  }
  return schema.stages.flatMap((stage: unknown) => {
    if (!stage || typeof stage !== 'object' || !('name' in stage) || typeof stage.name !== 'string') {
      return []
    }
    return [stage.name]
  })
}

export default function NewPipelineForm({ onCreated, onCancel }: {
  onCreated: (pipeline: Pipeline) => void
  onCancel: () => void
}) {
  const catalog = useCatalog(templatesApi.list, 'pipeline-presets')
  const currentMutation = useDraftMutationFence()
  const [name, setName] = useState('')
  const [presetId, setPresetId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const presets = catalog.data?.filter((preset) => preset.enabled) ?? []
  const selected = presets.find((preset) => preset.id === presetId)
  const unavailable = !!presetId && !selected
  const stages = selected ? stageNames(selected.schema) : []
  const options = [
    { value: '', label: 'Blank pipeline' },
    ...presets.map((preset) => ({ value: preset.id, label: preset.name })),
  ]
  if (unavailable) options.push({ value: presetId, label: 'Selected preset unavailable' })

  async function create(event: FormEvent) {
    event.preventDefault()
    const pipelineName = name.trim()
    if (!pipelineName || busy || unavailable) return

    const generation = useConfigurationDraftStore.getState().generation
    setBusy(true)
    setError(null)
    try {
      const pipeline = selected
        ? (await pipelineApi.createFromPreset(selected.id, pipelineName)).pipeline
        : await pipelineApi.create({ name: pipelineName, stages: [], edges: [], variables: {} })
      if (currentMutation(generation)) onCreated(pipeline)
    } catch (failure) {
      if (currentMutation(generation)) {
        setError(workspaceError(failure))
        setBusy(false)
      }
    }
  }

  return (
    <form className="panel pipeline-start-form" aria-labelledby="new-pipeline-title" onSubmit={create}>
      <div>
        <h2 id="new-pipeline-title">Create a pipeline</h2>
        <p className="workspace-note">Start from a preset, then review and configure its steps in the editor.</p>
      </div>
      <div className="panel-grid">
        <Field label="Pipeline name">
          <TextInput autoFocus required maxLength={255} value={name} onChange={(event) => setName(event.target.value)} disabled={busy} />
        </Field>
        <Field label="Starting point">
          <Select options={options} value={presetId} onChange={(event) => setPresetId(event.target.value)} disabled={busy} />
        </Field>
      </div>
      {catalog.loading && <p role="status" className="workspace-note">Loading presets…</p>}
      {catalog.error && <div className="workspace-actions">
        <p role="status" className="workspace-note">Presets are unavailable. You can still create a blank pipeline.</p>
        <button type="button" className="hud-btn" onClick={catalog.refresh} disabled={busy}>Reload presets</button>
      </div>}
      {!catalog.loading && !catalog.error && presets.length === 0 && <p role="status" className="workspace-note">No presets are available in this workspace.</p>}
      {selected && (
        <div className="pipeline-preset-preview">
          <div className="pipeline-preset-heading">
            <h3>{selected.name}</h3>
            <code title="Preset ID">{selected.id}</code>
          </div>
          {selected.description && <p>{selected.description}</p>}
          {stages.length > 0 && (
            <ul className="pipeline-preset-steps" role="list" aria-label="Preset steps">
              {stages.map((stage, index) => <li key={index}>{stage}</li>)}
            </ul>
          )}
        </div>
      )}
      <FormError>{error}</FormError>
      <Actions>
        <button type="submit" className="hud-btn hud-btn-primary" disabled={busy || !name.trim() || unavailable}>
          {busy ? 'Creating…' : 'Create pipeline'}
        </button>
        <button type="button" className="hud-btn" disabled={busy} onClick={onCancel}>Cancel</button>
      </Actions>
    </form>
  )
}
