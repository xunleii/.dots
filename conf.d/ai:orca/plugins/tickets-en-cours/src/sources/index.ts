// Registre plateforme -> adaptateur (R1) : une ligne par plateforme.
import type { Adapters } from './types'
import { gitlab } from './gitlab'
import { github } from './github'
import { jira } from './jira'

export const adapters: Adapters = { gitlab, github, jira }
