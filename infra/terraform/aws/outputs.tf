output "alb_dns_name" { value = aws_lb.main.dns_name }
output "documents_bucket" { value = aws_s3_bucket.documents.bucket }
output "db_endpoint" { value = aws_db_instance.main.address }
output "field_kms_alias" { value = aws_kms_alias.fields.name }
output "alerts_topic_arn" { value = aws_sns_topic.alerts.arn }
