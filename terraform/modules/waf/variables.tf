variable "name_prefix" { type = string }
variable "associate_alb" {
  description = "Whether to associate the WAF Web ACL with an ALB (must be known at plan time)."
  type        = bool
  default     = false
}
variable "alb_arn" {
  type    = string
  default = ""
}
variable "scope" {
  description = "The scope of this Web ACL. Valid values are REGIONAL or CLOUDFRONT."
  type        = string
  default     = "REGIONAL"
}
