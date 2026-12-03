variable "aws_account_id" {
  description = "AWS account containing the production CodeSkill instances"
  type        = string
  default     = "772759382177"
}

variable "aws_region" {
  description = "AWS region containing the production CodeSkill instances"
  type        = string
  default     = "ap-south-1"
}

variable "github_deploy_role_name" {
  description = "Existing GitHub Actions OIDC deployment role to add the SSM policy to"
  type        = string
  default     = "codeskill-prod-github-deploy"
}

variable "frontend_asg_name" {
  description = "Production frontend Auto Scaling group refreshed by deploy.yml"
  type        = string
  default     = "codeskill-frontend-asg"
}

variable "backend_asg_name" {
  description = "Production backend Auto Scaling group refreshed by deploy.yml"
  type        = string
  default     = "codeskill-backend-asg"
}
