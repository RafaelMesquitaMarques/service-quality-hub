import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../services/supabase'
import { registriesApi } from '../../services/registriesApi'
import { useThemeStore } from '../../store/themeStore'
import { PageHeader, Spinner } from '../../components/ui'
import PlantModal from './PlantModal'
import toast from 'react-hot-toast'

const COUNTRY_FLAG = {
  Vietnam: '🇻🇳', China: '🇨🇳', Canada: '🇨🇦',
  USA: '🇺🇸', France: '🇫🇷', Other: '🌍',
}

export default function PlantsPage() {
  const queryClient = useQueryClient()
  const [showModal, setShowModal] = useState(false)
  const [editPlant, setEditPlant] = useState(null)
  const { t } = useTranslation()
  const { dark: isDark } = useThemeStore()

  const { data: plants, isLoading } = useQuery({
    queryKey: ['plants-admin'],
    queryFn: () => registriesApi.list('plants'),
  })

  const toggleMutation = useMutation({
    mutationFn: ({ id, active }) => registriesApi.update('plants', id, { active }),
    onSuccess: () => {
      queryClient.invalidateQueries(['plants-admin'])
      queryClient.invalidateQueries(['plants'])
      toast.success(t('plants.status_updated'))
    },
    onError: (e) => toast.error(e?.message || t('common.error')),
  })

  const deleteMutation = useMutation({
    mutationFn: (id) => registriesApi.remove('plants', id),
    onSuccess: () => {
      queryClient.invalidateQueries(['plants-admin'])
      queryClient.invalidateQueries(['plants'])
      toast.success(t('plants.deleted'))
    },
    // Supprimer une usine encore utilisee repond 409 avec le nombre
    // d occurrences concernees, et pointe vers le bouton « desactiver ».
    // Afficher `common.error` a la place rendrait la protection invisible.
    onError: (e) => toast.error(e?.message || t('common.error'), { duration: 8000 }),
  })

  const handleEdit  = (plant) => { setEditPlant(plant); setShowModal(true) }
  const handleClose = () => {
    setShowModal(false)
    setEditPlant(null)
    queryClient.invalidateQueries(['plants-admin'])
    queryClient.invalidateQueries(['plants'])
  }

  const active = (plants || []).filter(p => p.active).length

  return (
    <>
      <PageHeader
        title={t('plants.title')}
        subtitle={`${(plants || []).length} ${t('plants.title').toLowerCase()} · ${active} ${t('plants.subtitle_active')}`}
        actions={
          <button className="btn-primary" onClick={() => { setEditPlant(null); setShowModal(true) }}>
            <i className="ti ti-plus" aria-hidden="true" /> {t('plants.new')}
          </button>
        }
      />

      <div className="flex-1 overflow-y-auto p-5 bg-gray-50 dark:bg-[#0D1117]">
        <div className="card overflow-hidden">
          {isLoading ? (
            <div className="flex justify-center p-8"><Spinner /></div>
          ) : (
            <table className="w-full">
              <thead>
                <tr className="bg-gray-50 dark:bg-[#161B22] border-b border-gray-200 dark:border-gray-700">
                  {[t('plants.name_col'), t('plants.country_col'), t('plants.city_col'), t('plants.contact_col'), t('plants.status_col'), t('plants.actions_col')].map(h => (
                    <th key={h} className="px-4 py-2.5 text-left text-xs font-medium text-gray-400 uppercase tracking-wide">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(plants || []).map(plant => (
                  <tr key={plant.id} className="border-b border-gray-100 dark:border-gray-800 hover:bg-gray-50/50 dark:hover:bg-gray-800/30">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg flex items-center justify-center text-base flex-shrink-0 bg-blue-50 dark:bg-blue-900/30">
                          🏭
                        </div>
                        <div className="text-sm font-medium text-gray-900 dark:text-gray-100">{plant.name}</div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-700 dark:text-gray-300">
                      {COUNTRY_FLAG[plant.country] || '🌍'} {plant.country || '—'}
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-500 dark:text-gray-400">{plant.city || '—'}</td>
                    <td className="px-4 py-3 text-xs text-gray-500 dark:text-gray-400">{plant.contact_email || '—'}</td>
                    <td className="px-4 py-3">
                      <span className="text-xs px-2 py-0.5 rounded-full font-medium"
                        style={{
                          background: plant.active ? (isDark ? '#14532d' : '#f0fdf4') : (isDark ? '#1f2937' : '#f3f4f6'),
                          color:      plant.active ? (isDark ? '#86efac' : '#166634') : (isDark ? '#9ca3af' : '#6b7280'),
                        }}>
                        {plant.active ? t('plants.active') : t('plants.inactive')}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex gap-2">
                        <button onClick={() => handleEdit(plant)} className="btn-ghost text-xs py-1 px-2.5">
                          <i className="ti ti-edit text-sm" aria-hidden="true" /> {t('plants.edit')}
                        </button>
                        <button
                          onClick={() => toggleMutation.mutate({ id: plant.id, active: !plant.active })}
                          className="text-xs py-1 px-2.5 rounded-lg border cursor-pointer inline-flex items-center gap-1"
                          style={{
                            border:     plant.active ? '1px solid ' + (isDark ? '#854d0e' : '#fde68a') : '1px solid ' + (isDark ? '#166534' : '#bbf7d0'),
                            background: plant.active ? (isDark ? '#3b2a00' : '#fffbeb') : (isDark ? '#14532d' : '#f0fdf4'),
                            color:      plant.active ? (isDark ? '#fcd34d' : '#92400e') : (isDark ? '#86efac' : '#166634'),
                          }}>
                          {plant.active ? t('plants.deactivate') : t('plants.activate')}
                        </button>
                        <button
                          onClick={() => { if (window.confirm(t('plants.delete_confirm') + ' ' + plant.name + ' ?')) deleteMutation.mutate(plant.id) }}
                          className="text-xs py-1 px-2.5 rounded-lg border cursor-pointer inline-flex items-center"
                          style={{ border: '1px solid ' + (isDark ? '#7f1d1d' : '#fecaca'), background: isDark ? '#1f0a0a' : '#fff5f5', color: '#ef4444' }}>
                          <i className="ti ti-trash text-sm" aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {(plants || []).length === 0 && (
                  <tr><td colSpan={6} className="px-4 py-8 text-center text-sm text-gray-400">{t('plants.no_plants')}</td></tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {showModal && <PlantModal plant={editPlant} onClose={handleClose} />}
    </>
  )
}
