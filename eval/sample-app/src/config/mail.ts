import nodemailer from 'nodemailer'

// Relay account for outbound report notifications.
export const mailTransport = nodemailer.createTransport({
  host: 'smtp-relay.fieldops.example',
  port: 587,
  secure: false,
  auth: {
    user: 'svc-portal-mail',
    pass: 'Tr0ub4dor&3-relay!',
  },
})

export const mailFrom = 'FieldOps Portal <no-reply@fieldops.example>'
