# Target cloud for the move off Vercel (SPEC section 12). Written and reviewed, not applied:
# applying needs an AWS account, a decision on region and an owner for the state bucket.
terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.70" }
  }
  # State in S3 with locking, created once by hand before the first plan:
  # backend "s3" { bucket = "msme-tfstate-<account>" key = "prod/terraform.tfstate" region = "ap-south-1" dynamodb_table = "msme-tfstate-lock" encrypt = true }
}

provider "aws" {
  region = var.region
  default_tags { tags = { app = "msme-syndication", env = var.env, managed_by = "terraform" } }
}

# Backups are copied to a second India region (Hyderabad).
provider "aws" {
  alias  = "dr"
  region = var.dr_region
  default_tags { tags = { app = "msme-syndication", env = var.env, managed_by = "terraform" } }
}
