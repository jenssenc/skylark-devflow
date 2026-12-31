import {lazy} from 'react'
import type {HoursPlugin} from '../workHours'
import {whGetOperation} from './api'
import {InlineHoursField,useInlineHours} from './InlineHours'
import {EffortLink} from './EffortPreview'
import {QuickHoursModal} from './QuickEntryModal'
import {EstimateField,RequirementEstimateModal,useClaimEstimate} from './RequirementEstimate'

export default {
  Page:lazy(()=>import('./index')),
  EffortLink,
  EstimateField,
  RequirementEstimateModal,
  QuickHoursModal,
  useClaimEstimate,
  operation:whGetOperation,
  useEntry(value,set,target){
    const state=useInlineHours(value,set,target)
    return {submitHours:state.submitHours,validateBeforeParent:state.validateBeforeParent,
      fields:(error)=><InlineHoursField state={state} hoursError={error}/>}
  },
} satisfies HoursPlugin
