# One customer-managed key per purpose, rotated yearly by AWS.
resource "aws_kms_key" "data" {
  description             = "${local.name} database, backups and documents"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

# Wraps the per-value data keys of encrypted fields (PAN, phone, bank account); replaces FIELD_ENCRYPTION_KEY.
resource "aws_kms_key" "fields" {
  description             = "${local.name} field-level encryption"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

resource "aws_kms_alias" "fields" {
  name          = "alias/${local.name}-fields"
  target_key_id = aws_kms_key.fields.key_id
}

resource "aws_kms_key" "dr" {
  provider                = aws.dr
  description             = "${local.name} backup copies in the DR region"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

# Values are set by hand (or by the secrets rotation runbook), never in Terraform state.
resource "aws_secretsmanager_secret" "app" {
  for_each   = toset(["BETTER_AUTH_SECRET", "FIELD_HASH_KEY", "CRON_SECRET", "DATABASE_URL"])
  name       = "${local.name}/${each.key}"
  kms_key_id = aws_kms_key.data.arn
}
