{{- define "astra.name" -}}astra{{- end -}}

{{- define "astra.fullname" -}}
{{- if eq .Release.Name "astra" -}}astra{{- else -}}{{ printf "%s-astra" .Release.Name | trunc 63 | trimSuffix "-" }}{{- end -}}
{{- end -}}

{{- define "astra.selectorLabels" -}}
app.kubernetes.io/name: {{ include "astra.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "astra.labels" -}}
{{ include "astra.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- end -}}

{{- define "astra.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}{{ default (include "astra.fullname" .) .Values.serviceAccount.name }}{{- else -}}{{ default "default" .Values.serviceAccount.name }}{{- end -}}
{{- end -}}

{{/* The address people use: baseUrl as given, or https://<subdomain>.<domain>. */}}
{{- define "astra.baseUrl" -}}
{{- if .Values.baseUrl -}}{{ .Values.baseUrl | trimSuffix "/" }}{{- else if .Values.domain -}}{{ printf "https://%s.%s" .Values.subdomain .Values.domain }}{{- end -}}
{{- end -}}

{{/* Stops an installation that cannot work, with a sentence that says what to set. */}}
{{- define "astra.validate" -}}
{{- if not (include "astra.baseUrl" .) -}}{{ fail "Set baseUrl to the address people will use to reach ASTRA, for example https://astra.example.com (or set domain, and the address is https://<subdomain>.<domain>)." }}{{- end -}}
{{- if not .Values.existingSecret -}}{{ fail "Set existingSecret to the name of a Secret holding ASTRA_SECRET and DATABASE_URL. See docs/deploy.md." }}{{- end -}}
{{- if eq .Values.auth.mode "oidc" -}}
{{- if not .Values.auth.oidc.existingSecret -}}
{{- if not .Values.auth.oidc.issuer -}}{{ fail "OIDC sign-in needs auth.oidc.issuer, the issuer URL of your identity provider (or auth.oidc.existingSecret). For GitHub sign-in set auth.mode=github." }}{{- end -}}
{{- if not .Values.auth.oidc.clientId -}}{{ fail "OIDC sign-in needs auth.oidc.clientId." }}{{- end -}}
{{- end -}}
{{- if and (not .Values.auth.oidc.adminGroup) (not .Values.accessFile) (not .Values.accessConfigMap) -}}{{ fail "OIDC sign-in needs auth.oidc.adminGroup (or an accessFile that names an admin group), or nobody could administer ASTRA." }}{{- end -}}
{{- else if eq .Values.auth.mode "github" -}}
{{- if not .Values.auth.github.clientId -}}{{ fail "GitHub sign-in needs auth.github.clientId." }}{{- end -}}
{{- else -}}{{ fail "auth.mode must be oidc or github." }}
{{- end -}}
{{- if and .Values.accessFile .Values.accessConfigMap -}}{{ fail "Set accessFile or accessConfigMap, not both." }}{{- end -}}
{{- if and .Values.ingress.enabled (not .Values.ingress.host) -}}{{ fail "ingress.enabled needs ingress.host." }}{{- end -}}
{{- end -}}
