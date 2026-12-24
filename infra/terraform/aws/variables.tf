variable "env" {
  type    = string
  default = "prod"
}
variable "region" {
  type    = string
  default = "ap-south-1" # Mumbai
}
variable "dr_region" {
  type    = string
  default = "ap-south-2" # Hyderabad
}
variable "domain_name" {
  type        = string
  description = "Public host name, for example app.example.in"
}
variable "certificate_arn" {
  type        = string
  description = "ACM certificate for domain_name in var.region"
}
variable "image" {
  type        = string
  description = "Container image built from infra/Dockerfile, for example <account>.dkr.ecr.ap-south-1.amazonaws.com/msme-web:<git sha>"
}
variable "web_desired_count" {
  type    = number
  default = 2
}
variable "db_instance_class" {
  type    = string
  default = "db.r6g.large"
}
variable "db_allocated_storage_gb" {
  type    = number
  default = 100
}
variable "document_retention_years" {
  type    = number
  default = 8 # set from the record-keeping policy (open question)
}
variable "allowed_admin_cidrs" {
  type        = list(string)
  default     = []
  description = "Office or VPN ranges allowed to reach /admin through the WAF; empty means no extra restriction"
}
