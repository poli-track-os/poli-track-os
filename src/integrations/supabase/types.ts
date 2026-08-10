export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      api_keys: {
        Row: {
          created_at: string
          id: string
          key_hash: string
          label: string
          last_used_at: string | null
          notes: string | null
          rate_limit_rpm: number
          revoked_at: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          key_hash: string
          label: string
          last_used_at?: string | null
          notes?: string | null
          rate_limit_rpm?: number
          revoked_at?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          key_hash?: string
          label?: string
          last_used_at?: string | null
          notes?: string | null
          rate_limit_rpm?: number
          revoked_at?: string | null
        }
        Relationships: []
      }
      beneficial_ownership: {
        Row: {
          content_hash: string
          control_type: string | null
          created_at: string
          data_source: string
          fetched_at: string
          id: string
          owned_company_id: string
          owner_actor_id: string | null
          owner_company_id: string | null
          ownership_percent: number | null
          raw_data: Json
          source_url: string | null
          trust_level: number | null
          valid_from: string | null
          valid_to: string | null
        }
        Insert: {
          content_hash?: string
          control_type?: string | null
          created_at?: string
          data_source: string
          fetched_at?: string
          id?: string
          owned_company_id: string
          owner_actor_id?: string | null
          owner_company_id?: string | null
          ownership_percent?: number | null
          raw_data?: Json
          source_url?: string | null
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Update: {
          content_hash?: string
          control_type?: string | null
          created_at?: string
          data_source?: string
          fetched_at?: string
          id?: string
          owned_company_id?: string
          owner_actor_id?: string | null
          owner_company_id?: string | null
          ownership_percent?: number | null
          raw_data?: Json
          source_url?: string | null
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "beneficial_ownership_owned_company_id_fkey"
            columns: ["owned_company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "beneficial_ownership_owner_actor_id_fkey"
            columns: ["owner_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "beneficial_ownership_owner_company_id_fkey"
            columns: ["owner_company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      claims: {
        Row: {
          data_source: string
          entity_id: string
          extraction_confidence: number | null
          extraction_model: string | null
          id: string
          key: string
          observed_at: string
          source_url: string | null
          superseded_by: string | null
          trust_level: number | null
          valid_from: string | null
          valid_to: string | null
          value: Json
          value_type: string
        }
        Insert: {
          data_source: string
          entity_id: string
          extraction_confidence?: number | null
          extraction_model?: string | null
          id?: string
          key: string
          observed_at?: string
          source_url?: string | null
          superseded_by?: string | null
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
          value: Json
          value_type: string
        }
        Update: {
          data_source?: string
          entity_id?: string
          extraction_confidence?: number | null
          extraction_model?: string | null
          id?: string
          key?: string
          observed_at?: string
          source_url?: string | null
          superseded_by?: string | null
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
          value?: Json
          value_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "claims_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "claims_superseded_by_fkey"
            columns: ["superseded_by"]
            isOneToOne: false
            referencedRelation: "claims"
            referencedColumns: ["id"]
          },
        ]
      }
      cofog_functions: {
        Row: {
          code: string
          color: string | null
          description: string | null
          icon: string | null
          label: string
          sort_order: number
        }
        Insert: {
          code: string
          color?: string | null
          description?: string | null
          icon?: string | null
          label: string
          sort_order: number
        }
        Update: {
          code?: string
          color?: string | null
          description?: string | null
          icon?: string | null
          label?: string
          sort_order?: number
        }
        Relationships: []
      }
      companies: {
        Row: {
          company_number: string | null
          created_at: string
          data_source: string
          dedupe_key: string
          dissolution_date: string | null
          entity_id: string | null
          fetched_at: string
          id: string
          incorporation_date: string | null
          jurisdiction_code: string | null
          legal_form: string | null
          name: string
          normalized_name: string
          raw_data: Json
          registry: string
          sector: string | null
          source_url: string | null
          status: string | null
          updated_at: string
          website: string | null
        }
        Insert: {
          company_number?: string | null
          created_at?: string
          data_source?: string
          dedupe_key: string
          dissolution_date?: string | null
          entity_id?: string | null
          fetched_at?: string
          id?: string
          incorporation_date?: string | null
          jurisdiction_code?: string | null
          legal_form?: string | null
          name: string
          normalized_name: string
          raw_data?: Json
          registry: string
          sector?: string | null
          source_url?: string | null
          status?: string | null
          updated_at?: string
          website?: string | null
        }
        Update: {
          company_number?: string | null
          created_at?: string
          data_source?: string
          dedupe_key?: string
          dissolution_date?: string | null
          entity_id?: string | null
          fetched_at?: string
          id?: string
          incorporation_date?: string | null
          jurisdiction_code?: string | null
          legal_form?: string | null
          name?: string
          normalized_name?: string
          raw_data?: Json
          registry?: string
          sector?: string | null
          source_url?: string | null
          status?: string | null
          updated_at?: string
          website?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "companies_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      companion_request_nonces: {
        Row: {
          created_at: string
          device_id: string
          nonce: string
          signed_at: string
        }
        Insert: {
          created_at?: string
          device_id: string
          nonce: string
          signed_at: string
        }
        Update: {
          created_at?: string
          device_id?: string
          nonce?: string
          signed_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "companion_request_nonces_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "editor_devices"
            referencedColumns: ["id"]
          },
        ]
      }
      company_officers: {
        Row: {
          actor_id: string | null
          company_id: string
          content_hash: string
          created_at: string
          data_source: string
          end_date: string | null
          fetched_at: string
          id: string
          name: string
          raw_data: Json
          role: string
          source_url: string | null
          start_date: string | null
        }
        Insert: {
          actor_id?: string | null
          company_id: string
          content_hash?: string
          created_at?: string
          data_source: string
          end_date?: string | null
          fetched_at?: string
          id?: string
          name: string
          raw_data?: Json
          role: string
          source_url?: string | null
          start_date?: string | null
        }
        Update: {
          actor_id?: string | null
          company_id?: string
          content_hash?: string
          created_at?: string
          data_source?: string
          end_date?: string | null
          fetched_at?: string
          id?: string
          name?: string
          raw_data?: Json
          role?: string
          source_url?: string | null
          start_date?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "company_officers_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "company_officers_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      connector_accounts: {
        Row: {
          capabilities: Json
          connector_type: string
          created_at: string
          created_by_editor_id: string
          cursor: Json
          display_name: string
          execution_mode: string
          id: string
          investigation_id: string
          local_device_id: string | null
          local_root_id: string | null
          oauth_material_reference: string | null
          oauth_pkce_challenge: string | null
          oauth_state_expires_at: string | null
          oauth_state_sha256: string | null
          revoked_at: string | null
          secret_reference: string | null
          selected_remote_ids: string[]
          status: string
          updated_at: string
          version: number
          watch_config: Json
        }
        Insert: {
          capabilities?: Json
          connector_type: string
          created_at?: string
          created_by_editor_id: string
          cursor?: Json
          display_name?: string
          execution_mode: string
          id?: string
          investigation_id: string
          local_device_id?: string | null
          local_root_id?: string | null
          oauth_material_reference?: string | null
          oauth_pkce_challenge?: string | null
          oauth_state_expires_at?: string | null
          oauth_state_sha256?: string | null
          revoked_at?: string | null
          secret_reference?: string | null
          selected_remote_ids?: string[]
          status?: string
          updated_at?: string
          version?: number
          watch_config?: Json
        }
        Update: {
          capabilities?: Json
          connector_type?: string
          created_at?: string
          created_by_editor_id?: string
          cursor?: Json
          display_name?: string
          execution_mode?: string
          id?: string
          investigation_id?: string
          local_device_id?: string | null
          local_root_id?: string | null
          oauth_material_reference?: string | null
          oauth_pkce_challenge?: string | null
          oauth_state_expires_at?: string | null
          oauth_state_sha256?: string | null
          revoked_at?: string | null
          secret_reference?: string | null
          selected_remote_ids?: string[]
          status?: string
          updated_at?: string
          version?: number
          watch_config?: Json
        }
        Relationships: [
          {
            foreignKeyName: "connector_accounts_created_by_editor_id_fkey"
            columns: ["created_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "connector_accounts_investigation_id_fkey"
            columns: ["investigation_id"]
            isOneToOne: false
            referencedRelation: "investigations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "connector_accounts_local_device_id_fkey"
            columns: ["local_device_id"]
            isOneToOne: false
            referencedRelation: "editor_devices"
            referencedColumns: ["id"]
          },
        ]
      }
      connector_sync_mappings: {
        Row: {
          connector_account_id: string
          id: string
          local_object_id: string
          local_object_type: string
          local_version: number
          managed_destination: boolean
          remote_id: string
          remote_revision: string | null
          tombstoned_at: string | null
          updated_at: string
        }
        Insert: {
          connector_account_id: string
          id?: string
          local_object_id: string
          local_object_type: string
          local_version: number
          managed_destination?: boolean
          remote_id: string
          remote_revision?: string | null
          tombstoned_at?: string | null
          updated_at?: string
        }
        Update: {
          connector_account_id?: string
          id?: string
          local_object_id?: string
          local_object_type?: string
          local_version?: number
          managed_destination?: boolean
          remote_id?: string
          remote_revision?: string | null
          tombstoned_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "connector_sync_mappings_connector_account_id_fkey"
            columns: ["connector_account_id"]
            isOneToOne: false
            referencedRelation: "connector_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      connector_watch_channels: {
        Row: {
          channel_id: string
          connector_account_id: string
          created_at: string
          expires_at: string
          id: string
          last_message_number: number | null
          last_notified_at: string | null
          last_resource_state: string | null
          remote_id: string
          resource_id: string
          status: string
          stopped_at: string | null
          token_sha256: string
          updated_at: string
        }
        Insert: {
          channel_id: string
          connector_account_id: string
          created_at?: string
          expires_at: string
          id?: string
          last_message_number?: number | null
          last_notified_at?: string | null
          last_resource_state?: string | null
          remote_id: string
          resource_id: string
          status?: string
          stopped_at?: string | null
          token_sha256: string
          updated_at?: string
        }
        Update: {
          channel_id?: string
          connector_account_id?: string
          created_at?: string
          expires_at?: string
          id?: string
          last_message_number?: number | null
          last_notified_at?: string | null
          last_resource_state?: string | null
          remote_id?: string
          resource_id?: string
          status?: string
          stopped_at?: string | null
          token_sha256?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "connector_watch_channels_connector_account_id_fkey"
            columns: ["connector_account_id"]
            isOneToOne: false
            referencedRelation: "connector_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      country_demographics: {
        Row: {
          area_km2: number | null
          country_code: string
          created_at: string
          data_source: string
          fetched_at: string
          gdp_million_eur: number | null
          gdp_per_capita_eur: number | null
          population: number | null
          source_url: string | null
          updated_at: string
          year: number
        }
        Insert: {
          area_km2?: number | null
          country_code: string
          created_at?: string
          data_source: string
          fetched_at?: string
          gdp_million_eur?: number | null
          gdp_per_capita_eur?: number | null
          population?: number | null
          source_url?: string | null
          updated_at?: string
          year: number
        }
        Update: {
          area_km2?: number | null
          country_code?: string
          created_at?: string
          data_source?: string
          fetched_at?: string
          gdp_million_eur?: number | null
          gdp_per_capita_eur?: number | null
          population?: number | null
          source_url?: string | null
          updated_at?: string
          year?: number
        }
        Relationships: []
      }
      country_metadata: {
        Row: {
          area_km2: number | null
          capital: string | null
          coordinates: Json | null
          country_code: string
          country_name: string
          created_at: string
          description: string | null
          entity_id: string | null
          flag_emoji: string
          flag_image_url: string | null
          head_of_government: string | null
          head_of_state: string | null
          locator_map_url: string | null
          officeholders: Json
          population: number | null
          source_updated_at: string
          summary: string | null
          updated_at: string
          wikipedia_title: string | null
          wikipedia_url: string | null
        }
        Insert: {
          area_km2?: number | null
          capital?: string | null
          coordinates?: Json | null
          country_code: string
          country_name: string
          created_at?: string
          description?: string | null
          entity_id?: string | null
          flag_emoji: string
          flag_image_url?: string | null
          head_of_government?: string | null
          head_of_state?: string | null
          locator_map_url?: string | null
          officeholders?: Json
          population?: number | null
          source_updated_at?: string
          summary?: string | null
          updated_at?: string
          wikipedia_title?: string | null
          wikipedia_url?: string | null
        }
        Update: {
          area_km2?: number | null
          capital?: string | null
          coordinates?: Json | null
          country_code?: string
          country_name?: string
          created_at?: string
          description?: string | null
          entity_id?: string | null
          flag_emoji?: string
          flag_image_url?: string | null
          head_of_government?: string | null
          head_of_state?: string | null
          locator_map_url?: string | null
          officeholders?: Json
          population?: number | null
          source_updated_at?: string
          summary?: string | null
          updated_at?: string
          wikipedia_title?: string | null
          wikipedia_url?: string | null
        }
        Relationships: []
      }
      data_sources: {
        Row: {
          base_url: string | null
          created_at: string
          description: string | null
          id: string
          is_active: boolean | null
          last_synced_at: string | null
          name: string
          source_type: Database["public"]["Enums"]["data_source_type"]
          total_records: number | null
        }
        Insert: {
          base_url?: string | null
          created_at?: string
          description?: string | null
          id?: string
          is_active?: boolean | null
          last_synced_at?: string | null
          name: string
          source_type: Database["public"]["Enums"]["data_source_type"]
          total_records?: number | null
        }
        Update: {
          base_url?: string | null
          created_at?: string
          description?: string | null
          id?: string
          is_active?: boolean | null
          last_synced_at?: string | null
          name?: string
          source_type?: Database["public"]["Enums"]["data_source_type"]
          total_records?: number | null
        }
        Relationships: []
      }
      device_pairing_challenges: {
        Row: {
          code_sha256: string
          consumed_at: string | null
          created_at: string
          device_id: string | null
          editor_profile_id: string
          expires_at: string
          id: string
          requested_fingerprint: string
        }
        Insert: {
          code_sha256: string
          consumed_at?: string | null
          created_at?: string
          device_id?: string | null
          editor_profile_id: string
          expires_at: string
          id?: string
          requested_fingerprint: string
        }
        Update: {
          code_sha256?: string
          consumed_at?: string | null
          created_at?: string
          device_id?: string | null
          editor_profile_id?: string
          expires_at?: string
          id?: string
          requested_fingerprint?: string
        }
        Relationships: [
          {
            foreignKeyName: "device_pairing_challenges_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: true
            referencedRelation: "editor_devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "device_pairing_challenges_editor_profile_id_fkey"
            columns: ["editor_profile_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      diagram_evidence_links: {
        Row: {
          created_at: string
          diagram_version_id: string
          element_id: string
          locator: Json
          target_id: string
          target_type: string
        }
        Insert: {
          created_at?: string
          diagram_version_id: string
          element_id: string
          locator?: Json
          target_id: string
          target_type: string
        }
        Update: {
          created_at?: string
          diagram_version_id?: string
          element_id?: string
          locator?: Json
          target_id?: string
          target_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "diagram_evidence_links_diagram_version_id_fkey"
            columns: ["diagram_version_id"]
            isOneToOne: false
            referencedRelation: "investigation_diagram_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      e2ee_reencryption_receipts: {
        Row: {
          created_at: string
          device_id: string
          envelope_count: number
          evidence_set_sha256: string
          id: string
          investigation_id: string
          signed_receipt: string
          submitted_by_editor_id: string
          target_editor_id: string
        }
        Insert: {
          created_at?: string
          device_id: string
          envelope_count: number
          evidence_set_sha256: string
          id?: string
          investigation_id: string
          signed_receipt: string
          submitted_by_editor_id: string
          target_editor_id: string
        }
        Update: {
          created_at?: string
          device_id?: string
          envelope_count?: number
          evidence_set_sha256?: string
          id?: string
          investigation_id?: string
          signed_receipt?: string
          submitted_by_editor_id?: string
          target_editor_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "e2ee_reencryption_receipts_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "editor_devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "e2ee_reencryption_receipts_investigation_id_fkey"
            columns: ["investigation_id"]
            isOneToOne: false
            referencedRelation: "investigations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "e2ee_reencryption_receipts_submitted_by_editor_id_fkey"
            columns: ["submitted_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "e2ee_reencryption_receipts_target_editor_id_fkey"
            columns: ["target_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      editor_devices: {
        Row: {
          age_recipient: string
          created_at: string
          editor_profile_id: string
          fingerprint: string
          id: string
          key_id: string
          last_used_at: string | null
          paired_at: string | null
          request_public_key: string
          status: string
        }
        Insert: {
          age_recipient: string
          created_at?: string
          editor_profile_id: string
          fingerprint: string
          id?: string
          key_id: string
          last_used_at?: string | null
          paired_at?: string | null
          request_public_key: string
          status?: string
        }
        Update: {
          age_recipient?: string
          created_at?: string
          editor_profile_id?: string
          fingerprint?: string
          id?: string
          key_id?: string
          last_used_at?: string | null
          paired_at?: string | null
          request_public_key?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "editor_devices_editor_profile_id_fkey"
            columns: ["editor_profile_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      editor_profiles: {
        Row: {
          created_at: string
          disabled: boolean
          expires_at: string | null
          id: string
          mfa_state: string
          principal_id: string
          private_owner_metadata: Json
          public_name: string
          public_name_verified_at: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          disabled?: boolean
          expires_at?: string | null
          id?: string
          mfa_state?: string
          principal_id: string
          private_owner_metadata?: Json
          public_name: string
          public_name_verified_at?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          disabled?: boolean
          expires_at?: string | null
          id?: string
          mfa_state?: string
          principal_id?: string
          private_owner_metadata?: Json
          public_name?: string
          public_name_verified_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "editor_profiles_principal_id_fkey"
            columns: ["principal_id"]
            isOneToOne: true
            referencedRelation: "mcp_writer_principals"
            referencedColumns: ["id"]
          },
        ]
      }
      entities: {
        Row: {
          canonical_name: string
          created_at: string
          first_seen_at: string
          id: string
          kind: string
          last_seen_at: string
          slug: string
          summary: string | null
          updated_at: string
        }
        Insert: {
          canonical_name: string
          created_at?: string
          first_seen_at?: string
          id?: string
          kind: string
          last_seen_at?: string
          slug: string
          summary?: string | null
          updated_at?: string
        }
        Update: {
          canonical_name?: string
          created_at?: string
          first_seen_at?: string
          id?: string
          kind?: string
          last_seen_at?: string
          slug?: string
          summary?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      entity_aliases: {
        Row: {
          created_at: string
          entity_id: string
          id: string
          scheme: string
          source: string | null
          trust_level: number | null
          valid_from: string | null
          valid_to: string | null
          value: string
        }
        Insert: {
          created_at?: string
          entity_id: string
          id?: string
          scheme: string
          source?: string | null
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
          value: string
        }
        Update: {
          created_at?: string
          entity_id?: string
          id?: string
          scheme?: string
          source?: string | null
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
          value?: string
        }
        Relationships: [
          {
            foreignKeyName: "entity_aliases_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      evidence_annotations: {
        Row: {
          body: string | null
          body_ciphertext: string | null
          created_at: string
          created_by_editor_id: string
          evidence_version_id: string
          id: string
          locator: Json
          supersedes_annotation_id: string | null
          tags: string[]
        }
        Insert: {
          body?: string | null
          body_ciphertext?: string | null
          created_at?: string
          created_by_editor_id: string
          evidence_version_id: string
          id?: string
          locator: Json
          supersedes_annotation_id?: string | null
          tags?: string[]
        }
        Update: {
          body?: string | null
          body_ciphertext?: string | null
          created_at?: string
          created_by_editor_id?: string
          evidence_version_id?: string
          id?: string
          locator?: Json
          supersedes_annotation_id?: string | null
          tags?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "evidence_annotations_created_by_editor_id_fkey"
            columns: ["created_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "evidence_annotations_evidence_version_id_fkey"
            columns: ["evidence_version_id"]
            isOneToOne: false
            referencedRelation: "investigation_evidence_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "evidence_annotations_supersedes_annotation_id_fkey"
            columns: ["supersedes_annotation_id"]
            isOneToOne: false
            referencedRelation: "evidence_annotations"
            referencedColumns: ["id"]
          },
        ]
      }
      evidence_key_allocations: {
        Row: {
          consumed_at: string | null
          created_at: string
          editor_profile_id: string
          encryption_context: string
          envelope_format: string
          expires_at: string
          id: string
          idempotency_key: string
          investigation_id: string
          status: string
          updated_at: string
          wrapped_key_ref: string | null
        }
        Insert: {
          consumed_at?: string | null
          created_at?: string
          editor_profile_id: string
          encryption_context: string
          envelope_format?: string
          expires_at: string
          id?: string
          idempotency_key: string
          investigation_id: string
          status?: string
          updated_at?: string
          wrapped_key_ref?: string | null
        }
        Update: {
          consumed_at?: string | null
          created_at?: string
          editor_profile_id?: string
          encryption_context?: string
          envelope_format?: string
          expires_at?: string
          id?: string
          idempotency_key?: string
          investigation_id?: string
          status?: string
          updated_at?: string
          wrapped_key_ref?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "evidence_key_allocations_editor_profile_id_fkey"
            columns: ["editor_profile_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "evidence_key_allocations_investigation_id_fkey"
            columns: ["investigation_id"]
            isOneToOne: false
            referencedRelation: "investigations"
            referencedColumns: ["id"]
          },
        ]
      }
      evidence_recipient_envelopes: {
        Row: {
          age_envelope: string
          created_at: string
          device_id: string | null
          evidence_version_id: string
          recovery_key_id: string | null
        }
        Insert: {
          age_envelope: string
          created_at?: string
          device_id?: string | null
          evidence_version_id: string
          recovery_key_id?: string | null
        }
        Update: {
          age_envelope?: string
          created_at?: string
          device_id?: string | null
          evidence_version_id?: string
          recovery_key_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "evidence_recipient_envelopes_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "editor_devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "evidence_recipient_envelopes_evidence_version_id_fkey"
            columns: ["evidence_version_id"]
            isOneToOne: false
            referencedRelation: "investigation_evidence_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      evidence_uploads: {
        Row: {
          blob_path: string
          committed_at: string | null
          created_at: string
          evidence_id: string
          expected_cipher_sha256: string
          expected_size_bytes: number
          expires_at: string
          id: string
          initial_metadata: Json
          upload_token_sha256: string
          version: number
        }
        Insert: {
          blob_path: string
          committed_at?: string | null
          created_at?: string
          evidence_id: string
          expected_cipher_sha256: string
          expected_size_bytes: number
          expires_at: string
          id?: string
          initial_metadata: Json
          upload_token_sha256: string
          version: number
        }
        Update: {
          blob_path?: string
          committed_at?: string | null
          created_at?: string
          evidence_id?: string
          expected_cipher_sha256?: string
          expected_size_bytes?: number
          expires_at?: string
          id?: string
          initial_metadata?: Json
          upload_token_sha256?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "evidence_uploads_evidence_id_fkey"
            columns: ["evidence_id"]
            isOneToOne: false
            referencedRelation: "investigation_evidence"
            referencedColumns: ["id"]
          },
        ]
      }
      evidence_verification_results: {
        Row: {
          actor_type: string
          check_type: string
          created_at: string
          detail: Json
          device_id: string | null
          evidence_version_id: string
          id: string
          input_sha256: string
          passed: boolean
          signed_result: string | null
          worker_identity: string
        }
        Insert: {
          actor_type: string
          check_type: string
          created_at?: string
          detail?: Json
          device_id?: string | null
          evidence_version_id: string
          id?: string
          input_sha256: string
          passed: boolean
          signed_result?: string | null
          worker_identity: string
        }
        Update: {
          actor_type?: string
          check_type?: string
          created_at?: string
          detail?: Json
          device_id?: string | null
          evidence_version_id?: string
          id?: string
          input_sha256?: string
          passed?: boolean
          signed_result?: string | null
          worker_identity?: string
        }
        Relationships: [
          {
            foreignKeyName: "evidence_verification_results_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "editor_devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "evidence_verification_results_evidence_version_id_fkey"
            columns: ["evidence_version_id"]
            isOneToOne: false
            referencedRelation: "investigation_evidence_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      government_expenditure: {
        Row: {
          amount_million_eur: number | null
          cofog_code: string
          cofog_label: string
          country_code: string
          created_at: string
          data_source: string
          fetched_at: string
          id: string
          is_provisional: boolean
          na_item: string
          pct_of_gdp: number | null
          pct_of_total_expenditure: number | null
          sector: string
          source_url: string | null
          updated_at: string
          year: number
        }
        Insert: {
          amount_million_eur?: number | null
          cofog_code: string
          cofog_label: string
          country_code: string
          created_at?: string
          data_source?: string
          fetched_at?: string
          id?: string
          is_provisional?: boolean
          na_item?: string
          pct_of_gdp?: number | null
          pct_of_total_expenditure?: number | null
          sector?: string
          source_url?: string | null
          updated_at?: string
          year: number
        }
        Update: {
          amount_million_eur?: number | null
          cofog_code?: string
          cofog_label?: string
          country_code?: string
          created_at?: string
          data_source?: string
          fetched_at?: string
          id?: string
          is_provisional?: boolean
          na_item?: string
          pct_of_gdp?: number | null
          pct_of_total_expenditure?: number | null
          sector?: string
          source_url?: string | null
          updated_at?: string
          year?: number
        }
        Relationships: []
      }
      influence_actors: {
        Row: {
          actor_kind: string
          country_code: string | null
          country_name: string | null
          created_at: string
          data_source: string
          description: string | null
          entity_id: string | null
          external_id: string | null
          fetched_at: string
          id: string
          is_pep: boolean
          is_state_linked: boolean
          jurisdiction: string | null
          name: string
          normalized_name: string
          raw_data: Json
          sector: string | null
          source_url: string | null
          trust_level: number | null
          updated_at: string
          website: string | null
        }
        Insert: {
          actor_kind: string
          country_code?: string | null
          country_name?: string | null
          created_at?: string
          data_source: string
          description?: string | null
          entity_id?: string | null
          external_id?: string | null
          fetched_at?: string
          id?: string
          is_pep?: boolean
          is_state_linked?: boolean
          jurisdiction?: string | null
          name: string
          normalized_name: string
          raw_data?: Json
          sector?: string | null
          source_url?: string | null
          trust_level?: number | null
          updated_at?: string
          website?: string | null
        }
        Update: {
          actor_kind?: string
          country_code?: string | null
          country_name?: string | null
          created_at?: string
          data_source?: string
          description?: string | null
          entity_id?: string | null
          external_id?: string | null
          fetched_at?: string
          id?: string
          is_pep?: boolean
          is_state_linked?: boolean
          jurisdiction?: string | null
          name?: string
          normalized_name?: string
          raw_data?: Json
          sector?: string | null
          source_url?: string | null
          trust_level?: number | null
          updated_at?: string
          website?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "influence_actors_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      influence_clients: {
        Row: {
          actor_id: string | null
          client_kind: string
          company_id: string | null
          country_code: string | null
          country_name: string | null
          created_at: string
          data_source: string
          entity_id: string | null
          external_client_id: string | null
          fetched_at: string
          id: string
          is_foreign_principal: boolean
          name: string
          normalized_name: string
          principal_country_code: string | null
          principal_country_name: string | null
          raw_data: Json
          sector: string | null
          source_url: string | null
          trust_level: number | null
          updated_at: string
        }
        Insert: {
          actor_id?: string | null
          client_kind?: string
          company_id?: string | null
          country_code?: string | null
          country_name?: string | null
          created_at?: string
          data_source: string
          entity_id?: string | null
          external_client_id?: string | null
          fetched_at?: string
          id?: string
          is_foreign_principal?: boolean
          name: string
          normalized_name: string
          principal_country_code?: string | null
          principal_country_name?: string | null
          raw_data?: Json
          sector?: string | null
          source_url?: string | null
          trust_level?: number | null
          updated_at?: string
        }
        Update: {
          actor_id?: string | null
          client_kind?: string
          company_id?: string | null
          country_code?: string | null
          country_name?: string | null
          created_at?: string
          data_source?: string
          entity_id?: string | null
          external_client_id?: string | null
          fetched_at?: string
          id?: string
          is_foreign_principal?: boolean
          name?: string
          normalized_name?: string
          principal_country_code?: string | null
          principal_country_name?: string | null
          raw_data?: Json
          sector?: string | null
          source_url?: string | null
          trust_level?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "influence_clients_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_clients_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_clients_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      influence_contacts: {
        Row: {
          client_id: string | null
          contact_date: string | null
          contact_type: string
          content_hash: string
          created_at: string
          data_source: string
          fetched_at: string
          filing_id: string | null
          id: string
          lobby_actor_id: string | null
          location: string | null
          raw_data: Json
          source_url: string | null
          subject: string | null
          target_actor_id: string | null
          target_country_code: string | null
          target_institution: string | null
          target_name: string | null
          target_politician_id: string | null
          trust_level: number | null
        }
        Insert: {
          client_id?: string | null
          contact_date?: string | null
          contact_type?: string
          content_hash?: string
          created_at?: string
          data_source: string
          fetched_at?: string
          filing_id?: string | null
          id?: string
          lobby_actor_id?: string | null
          location?: string | null
          raw_data?: Json
          source_url?: string | null
          subject?: string | null
          target_actor_id?: string | null
          target_country_code?: string | null
          target_institution?: string | null
          target_name?: string | null
          target_politician_id?: string | null
          trust_level?: number | null
        }
        Update: {
          client_id?: string | null
          contact_date?: string | null
          contact_type?: string
          content_hash?: string
          created_at?: string
          data_source?: string
          fetched_at?: string
          filing_id?: string | null
          id?: string
          lobby_actor_id?: string | null
          location?: string | null
          raw_data?: Json
          source_url?: string | null
          subject?: string | null
          target_actor_id?: string | null
          target_country_code?: string | null
          target_institution?: string | null
          target_name?: string | null
          target_politician_id?: string | null
          trust_level?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "influence_contacts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "influence_clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_contacts_filing_id_fkey"
            columns: ["filing_id"]
            isOneToOne: false
            referencedRelation: "influence_filings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_contacts_lobby_actor_id_fkey"
            columns: ["lobby_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_contacts_target_actor_id_fkey"
            columns: ["target_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_contacts_target_politician_id_fkey"
            columns: ["target_politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "influence_contacts_target_politician_id_fkey"
            columns: ["target_politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_contacts_target_politician_id_fkey"
            columns: ["target_politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      influence_filings: {
        Row: {
          amount_high: number | null
          amount_low: number | null
          amount_reported: number | null
          client_id: string | null
          client_name: string | null
          created_at: string
          currency: string
          data_source: string
          description: string | null
          fetched_at: string
          filing_id: string
          filing_type: string
          id: string
          issue_areas: string[]
          period_end: string | null
          period_start: string | null
          principal_country_code: string | null
          principal_country_name: string | null
          quarter: number | null
          raw_data: Json
          registrant_actor_id: string | null
          registrant_name: string | null
          source_url: string | null
          target_institutions: string[]
          trust_level: number | null
          updated_at: string
          year: number | null
        }
        Insert: {
          amount_high?: number | null
          amount_low?: number | null
          amount_reported?: number | null
          client_id?: string | null
          client_name?: string | null
          created_at?: string
          currency?: string
          data_source: string
          description?: string | null
          fetched_at?: string
          filing_id: string
          filing_type: string
          id?: string
          issue_areas?: string[]
          period_end?: string | null
          period_start?: string | null
          principal_country_code?: string | null
          principal_country_name?: string | null
          quarter?: number | null
          raw_data?: Json
          registrant_actor_id?: string | null
          registrant_name?: string | null
          source_url?: string | null
          target_institutions?: string[]
          trust_level?: number | null
          updated_at?: string
          year?: number | null
        }
        Update: {
          amount_high?: number | null
          amount_low?: number | null
          amount_reported?: number | null
          client_id?: string | null
          client_name?: string | null
          created_at?: string
          currency?: string
          data_source?: string
          description?: string | null
          fetched_at?: string
          filing_id?: string
          filing_type?: string
          id?: string
          issue_areas?: string[]
          period_end?: string | null
          period_start?: string | null
          principal_country_code?: string | null
          principal_country_name?: string | null
          quarter?: number | null
          raw_data?: Json
          registrant_actor_id?: string | null
          registrant_name?: string | null
          source_url?: string | null
          target_institutions?: string[]
          trust_level?: number | null
          updated_at?: string
          year?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "influence_filings_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "influence_clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_filings_registrant_actor_id_fkey"
            columns: ["registrant_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
        ]
      }
      influence_money: {
        Row: {
          amount_exact: number | null
          amount_high: number | null
          amount_low: number | null
          content_hash: string
          created_at: string
          currency: string
          data_source: string
          description: string | null
          fetched_at: string
          filing_id: string | null
          id: string
          money_type: string
          payer_actor_id: string | null
          payer_client_id: string | null
          period_end: string | null
          period_start: string | null
          raw_data: Json
          recipient_actor_id: string | null
          recipient_company_id: string | null
          source_url: string | null
          trust_level: number | null
        }
        Insert: {
          amount_exact?: number | null
          amount_high?: number | null
          amount_low?: number | null
          content_hash?: string
          created_at?: string
          currency?: string
          data_source: string
          description?: string | null
          fetched_at?: string
          filing_id?: string | null
          id?: string
          money_type: string
          payer_actor_id?: string | null
          payer_client_id?: string | null
          period_end?: string | null
          period_start?: string | null
          raw_data?: Json
          recipient_actor_id?: string | null
          recipient_company_id?: string | null
          source_url?: string | null
          trust_level?: number | null
        }
        Update: {
          amount_exact?: number | null
          amount_high?: number | null
          amount_low?: number | null
          content_hash?: string
          created_at?: string
          currency?: string
          data_source?: string
          description?: string | null
          fetched_at?: string
          filing_id?: string | null
          id?: string
          money_type?: string
          payer_actor_id?: string | null
          payer_client_id?: string | null
          period_end?: string | null
          period_start?: string | null
          raw_data?: Json
          recipient_actor_id?: string | null
          recipient_company_id?: string | null
          source_url?: string | null
          trust_level?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "influence_money_filing_id_fkey"
            columns: ["filing_id"]
            isOneToOne: false
            referencedRelation: "influence_filings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_money_payer_actor_id_fkey"
            columns: ["payer_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_money_payer_client_id_fkey"
            columns: ["payer_client_id"]
            isOneToOne: false
            referencedRelation: "influence_clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_money_recipient_actor_id_fkey"
            columns: ["recipient_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influence_money_recipient_company_id_fkey"
            columns: ["recipient_company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      investigation_diagram_versions: {
        Row: {
          conflict_of_version: number | null
          created_at: string
          created_by_editor_id: string
          diagram_id: string
          id: string
          is_conflict_copy: boolean
          parent_version_id: string | null
          scene_ciphertext: string | null
          scene_json: Json | null
          scene_sha256: string
          version: number
        }
        Insert: {
          conflict_of_version?: number | null
          created_at?: string
          created_by_editor_id: string
          diagram_id: string
          id?: string
          is_conflict_copy?: boolean
          parent_version_id?: string | null
          scene_ciphertext?: string | null
          scene_json?: Json | null
          scene_sha256: string
          version: number
        }
        Update: {
          conflict_of_version?: number | null
          created_at?: string
          created_by_editor_id?: string
          diagram_id?: string
          id?: string
          is_conflict_copy?: boolean
          parent_version_id?: string | null
          scene_ciphertext?: string | null
          scene_json?: Json | null
          scene_sha256?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "investigation_diagram_versions_created_by_editor_id_fkey"
            columns: ["created_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "investigation_diagram_versions_diagram_id_fkey"
            columns: ["diagram_id"]
            isOneToOne: false
            referencedRelation: "investigation_diagrams"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "investigation_diagram_versions_parent_version_id_fkey"
            columns: ["parent_version_id"]
            isOneToOne: false
            referencedRelation: "investigation_diagram_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      investigation_diagrams: {
        Row: {
          active_editor_id: string | null
          created_at: string
          created_by_editor_id: string
          current_version: number
          editor_lease_expires_at: string | null
          id: string
          investigation_id: string
          title: string
          updated_at: string
        }
        Insert: {
          active_editor_id?: string | null
          created_at?: string
          created_by_editor_id: string
          current_version?: number
          editor_lease_expires_at?: string | null
          id?: string
          investigation_id: string
          title: string
          updated_at?: string
        }
        Update: {
          active_editor_id?: string | null
          created_at?: string
          created_by_editor_id?: string
          current_version?: number
          editor_lease_expires_at?: string | null
          id?: string
          investigation_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "investigation_diagrams_active_editor_id_fkey"
            columns: ["active_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "investigation_diagrams_created_by_editor_id_fkey"
            columns: ["created_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "investigation_diagrams_investigation_id_fkey"
            columns: ["investigation_id"]
            isOneToOne: false
            referencedRelation: "investigations"
            referencedColumns: ["id"]
          },
        ]
      }
      investigation_evidence: {
        Row: {
          created_at: string
          created_by_editor_id: string
          current_version: number
          id: string
          investigation_id: string
          label: string
          redistribution_policy: string
          retention_policy: string
          sensitivity: string
          status: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by_editor_id: string
          current_version?: number
          id?: string
          investigation_id: string
          label: string
          redistribution_policy?: string
          retention_policy: string
          sensitivity?: string
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by_editor_id?: string
          current_version?: number
          id?: string
          investigation_id?: string
          label?: string
          redistribution_policy?: string
          retention_policy?: string
          sensitivity?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "investigation_evidence_created_by_editor_id_fkey"
            columns: ["created_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "investigation_evidence_investigation_id_fkey"
            columns: ["investigation_id"]
            isOneToOne: false
            referencedRelation: "investigations"
            referencedColumns: ["id"]
          },
        ]
      }
      investigation_evidence_versions: {
        Row: {
          blob_path: string
          ciphertext_sha256: string
          connector_name: string
          connector_version: string
          created_at: string
          created_by_editor_id: string
          derivation: Json
          encrypted_provenance: string | null
          encryption_mode: string
          evidence_id: string
          id: string
          locators: Json
          media_type: string
          observed_at: string | null
          parser_version: string | null
          plaintext_sha256: string | null
          retrieved_at: string
          size_bytes: number
          source_record_id: string | null
          source_type: string
          source_uri: string | null
          verification_state: string
          version: number
          wrapped_key_ref: string | null
        }
        Insert: {
          blob_path: string
          ciphertext_sha256: string
          connector_name: string
          connector_version: string
          created_at?: string
          created_by_editor_id: string
          derivation?: Json
          encrypted_provenance?: string | null
          encryption_mode: string
          evidence_id: string
          id?: string
          locators?: Json
          media_type: string
          observed_at?: string | null
          parser_version?: string | null
          plaintext_sha256?: string | null
          retrieved_at: string
          size_bytes: number
          source_record_id?: string | null
          source_type?: string
          source_uri?: string | null
          verification_state?: string
          version: number
          wrapped_key_ref?: string | null
        }
        Update: {
          blob_path?: string
          ciphertext_sha256?: string
          connector_name?: string
          connector_version?: string
          created_at?: string
          created_by_editor_id?: string
          derivation?: Json
          encrypted_provenance?: string | null
          encryption_mode?: string
          evidence_id?: string
          id?: string
          locators?: Json
          media_type?: string
          observed_at?: string | null
          parser_version?: string | null
          plaintext_sha256?: string | null
          retrieved_at?: string
          size_bytes?: number
          source_record_id?: string | null
          source_type?: string
          source_uri?: string | null
          verification_state?: string
          version?: number
          wrapped_key_ref?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "investigation_evidence_versions_created_by_editor_id_fkey"
            columns: ["created_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "investigation_evidence_versions_evidence_id_fkey"
            columns: ["evidence_id"]
            isOneToOne: false
            referencedRelation: "investigation_evidence"
            referencedColumns: ["id"]
          },
        ]
      }
      investigation_memberships: {
        Row: {
          access_state: string
          editor_profile_id: string
          expires_at: string | null
          granted_at: string
          granted_by_editor_id: string
          investigation_id: string
          revoked_at: string | null
          role: string
        }
        Insert: {
          access_state?: string
          editor_profile_id: string
          expires_at?: string | null
          granted_at?: string
          granted_by_editor_id: string
          investigation_id: string
          revoked_at?: string | null
          role: string
        }
        Update: {
          access_state?: string
          editor_profile_id?: string
          expires_at?: string | null
          granted_at?: string
          granted_by_editor_id?: string
          investigation_id?: string
          revoked_at?: string | null
          role?: string
        }
        Relationships: [
          {
            foreignKeyName: "investigation_memberships_editor_profile_id_fkey"
            columns: ["editor_profile_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "investigation_memberships_granted_by_editor_id_fkey"
            columns: ["granted_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "investigation_memberships_investigation_id_fkey"
            columns: ["investigation_id"]
            isOneToOne: false
            referencedRelation: "investigations"
            referencedColumns: ["id"]
          },
        ]
      }
      investigation_note_versions: {
        Row: {
          content_ciphertext: string | null
          content_markdown: string | null
          content_sha256: string
          created_at: string
          created_by_editor_id: string
          id: string
          note_id: string
          parent_version_id: string | null
          version: number
        }
        Insert: {
          content_ciphertext?: string | null
          content_markdown?: string | null
          content_sha256: string
          created_at?: string
          created_by_editor_id: string
          id?: string
          note_id: string
          parent_version_id?: string | null
          version: number
        }
        Update: {
          content_ciphertext?: string | null
          content_markdown?: string | null
          content_sha256?: string
          created_at?: string
          created_by_editor_id?: string
          id?: string
          note_id?: string
          parent_version_id?: string | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "investigation_note_versions_created_by_editor_id_fkey"
            columns: ["created_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "investigation_note_versions_note_id_fkey"
            columns: ["note_id"]
            isOneToOne: false
            referencedRelation: "investigation_notes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "investigation_note_versions_parent_version_id_fkey"
            columns: ["parent_version_id"]
            isOneToOne: false
            referencedRelation: "investigation_note_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      investigation_notes: {
        Row: {
          created_at: string
          created_by_editor_id: string
          current_version: number
          id: string
          investigation_id: string
          title: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by_editor_id: string
          current_version?: number
          id?: string
          investigation_id: string
          title: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by_editor_id?: string
          current_version?: number
          id?: string
          investigation_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "investigation_notes_created_by_editor_id_fkey"
            columns: ["created_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "investigation_notes_investigation_id_fkey"
            columns: ["investigation_id"]
            isOneToOne: false
            referencedRelation: "investigations"
            referencedColumns: ["id"]
          },
        ]
      }
      investigation_text_chunks: {
        Row: {
          chunk_index: number
          content: string
          created_at: string
          evidence_version_id: string
          id: string
          locator: Json
          parser_version: string
          search_vector: unknown
        }
        Insert: {
          chunk_index: number
          content: string
          created_at?: string
          evidence_version_id: string
          id?: string
          locator: Json
          parser_version: string
          search_vector?: unknown
        }
        Update: {
          chunk_index?: number
          content?: string
          created_at?: string
          evidence_version_id?: string
          id?: string
          locator?: Json
          parser_version?: string
          search_vector?: unknown
        }
        Relationships: [
          {
            foreignKeyName: "investigation_text_chunks_evidence_version_id_fkey"
            columns: ["evidence_version_id"]
            isOneToOne: false
            referencedRelation: "investigation_evidence_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      investigations: {
        Row: {
          created_at: string
          encryption_mode: string
          id: string
          owner_editor_id: string
          slug: string
          status: string
          summary: string | null
          title: string
          updated_at: string
          version: number
        }
        Insert: {
          created_at?: string
          encryption_mode: string
          id?: string
          owner_editor_id: string
          slug: string
          status?: string
          summary?: string | null
          title: string
          updated_at?: string
          version?: number
        }
        Update: {
          created_at?: string
          encryption_mode?: string
          id?: string
          owner_editor_id?: string
          slug?: string
          status?: string
          summary?: string | null
          title?: string
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "investigations_owner_editor_id_fkey"
            columns: ["owner_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      lobby_meetings: {
        Row: {
          commissioner_org: string | null
          created_at: string
          data_source: string
          fetched_at: string
          id: string
          lobby_id: string | null
          meeting_date: string
          politician_id: string | null
          role_of_politician: string | null
          source_url: string | null
          subject: string | null
        }
        Insert: {
          commissioner_org?: string | null
          created_at?: string
          data_source: string
          fetched_at?: string
          id?: string
          lobby_id?: string | null
          meeting_date: string
          politician_id?: string | null
          role_of_politician?: string | null
          source_url?: string | null
          subject?: string | null
        }
        Update: {
          commissioner_org?: string | null
          created_at?: string
          data_source?: string
          fetched_at?: string
          id?: string
          lobby_id?: string | null
          meeting_date?: string
          politician_id?: string | null
          role_of_politician?: string | null
          source_url?: string | null
          subject?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "lobby_meetings_lobby_id_fkey"
            columns: ["lobby_id"]
            isOneToOne: false
            referencedRelation: "lobby_organisations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lobby_meetings_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "lobby_meetings_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lobby_meetings_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      lobby_organisations: {
        Row: {
          accreditation_count: number | null
          category: string | null
          country_of_hq: string | null
          created_at: string
          data_source: string
          fetched_at: string
          id: string
          last_updated_tr: string | null
          legal_name: string | null
          name: string
          registered_at: string | null
          source_url: string | null
          subcategory: string | null
          transparency_id: string
          updated_at: string
          website: string | null
        }
        Insert: {
          accreditation_count?: number | null
          category?: string | null
          country_of_hq?: string | null
          created_at?: string
          data_source?: string
          fetched_at?: string
          id?: string
          last_updated_tr?: string | null
          legal_name?: string | null
          name: string
          registered_at?: string | null
          source_url?: string | null
          subcategory?: string | null
          transparency_id: string
          updated_at?: string
          website?: string | null
        }
        Update: {
          accreditation_count?: number | null
          category?: string | null
          country_of_hq?: string | null
          created_at?: string
          data_source?: string
          fetched_at?: string
          id?: string
          last_updated_tr?: string | null
          legal_name?: string | null
          name?: string
          registered_at?: string | null
          source_url?: string | null
          subcategory?: string | null
          transparency_id?: string
          updated_at?: string
          website?: string | null
        }
        Relationships: []
      }
      lobby_spend: {
        Row: {
          category_breakdown: Json | null
          created_at: string
          data_source: string
          declared_amount_eur_high: number | null
          declared_amount_eur_low: number | null
          fetched_at: string
          full_time_equivalents: number | null
          id: string
          lobby_id: string
          source_url: string | null
          year: number
        }
        Insert: {
          category_breakdown?: Json | null
          created_at?: string
          data_source: string
          declared_amount_eur_high?: number | null
          declared_amount_eur_low?: number | null
          fetched_at?: string
          full_time_equivalents?: number | null
          id?: string
          lobby_id: string
          source_url?: string | null
          year: number
        }
        Update: {
          category_breakdown?: Json | null
          created_at?: string
          data_source?: string
          declared_amount_eur_high?: number | null
          declared_amount_eur_low?: number | null
          fetched_at?: string
          full_time_equivalents?: number | null
          id?: string
          lobby_id?: string
          source_url?: string | null
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "lobby_spend_lobby_id_fkey"
            columns: ["lobby_id"]
            isOneToOne: false
            referencedRelation: "lobby_organisations"
            referencedColumns: ["id"]
          },
        ]
      }
      mcp_audit_events: {
        Row: {
          created_at: string
          event_type: string
          id: string
          oauth_client_id: string
          object_id: string | null
          object_type: string
          payload_sha256: string
          principal_subject: string
          request_id: string | null
        }
        Insert: {
          created_at?: string
          event_type: string
          id?: string
          oauth_client_id: string
          object_id?: string | null
          object_type: string
          payload_sha256: string
          principal_subject: string
          request_id?: string | null
        }
        Update: {
          created_at?: string
          event_type?: string
          id?: string
          oauth_client_id?: string
          object_id?: string | null
          object_type?: string
          payload_sha256?: string
          principal_subject?: string
          request_id?: string | null
        }
        Relationships: []
      }
      mcp_evidence_submissions: {
        Row: {
          connector_name: string
          connector_version: string
          content_base64: string
          content_sha256: string
          created_at: string
          id: string
          idempotency_key: string
          manifest_sha256: string
          media_type: string
          oauth_client_id: string
          observed_at: string | null
          retrieved_at: string
          size_bytes: number
          source_record_id: string | null
          source_type: string
          source_uri: string
          status: string
          submitted_by_subject: string
        }
        Insert: {
          connector_name: string
          connector_version: string
          content_base64: string
          content_sha256: string
          created_at?: string
          id?: string
          idempotency_key: string
          manifest_sha256: string
          media_type: string
          oauth_client_id: string
          observed_at?: string | null
          retrieved_at: string
          size_bytes: number
          source_record_id?: string | null
          source_type: string
          source_uri: string
          status?: string
          submitted_by_subject: string
        }
        Update: {
          connector_name?: string
          connector_version?: string
          content_base64?: string
          content_sha256?: string
          created_at?: string
          id?: string
          idempotency_key?: string
          manifest_sha256?: string
          media_type?: string
          oauth_client_id?: string
          observed_at?: string | null
          retrieved_at?: string
          size_bytes?: number
          source_record_id?: string | null
          source_type?: string
          source_uri?: string
          status?: string
          submitted_by_subject?: string
        }
        Relationships: []
      }
      mcp_relationship_proposals: {
        Row: {
          context: string | null
          created_at: string
          evidence_locator: Json
          exact_quote: string | null
          id: string
          object_entity_id: string
          predicate: string
          proposal_sha256: string
          review_state: string
          reviewed_at: string | null
          reviewed_by: string | null
          reviewer_notes: string | null
          role: string | null
          subject_entity_id: string
          submission_id: string
          valid_from: string | null
          valid_to: string | null
        }
        Insert: {
          context?: string | null
          created_at?: string
          evidence_locator?: Json
          exact_quote?: string | null
          id?: string
          object_entity_id: string
          predicate: string
          proposal_sha256: string
          review_state?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          reviewer_notes?: string | null
          role?: string | null
          subject_entity_id: string
          submission_id: string
          valid_from?: string | null
          valid_to?: string | null
        }
        Update: {
          context?: string | null
          created_at?: string
          evidence_locator?: Json
          exact_quote?: string | null
          id?: string
          object_entity_id?: string
          predicate?: string
          proposal_sha256?: string
          review_state?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          reviewer_notes?: string | null
          role?: string | null
          subject_entity_id?: string
          submission_id?: string
          valid_from?: string | null
          valid_to?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "mcp_relationship_proposals_object_entity_id_fkey"
            columns: ["object_entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mcp_relationship_proposals_subject_entity_id_fkey"
            columns: ["subject_entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mcp_relationship_proposals_submission_id_fkey"
            columns: ["submission_id"]
            isOneToOne: false
            referencedRelation: "mcp_evidence_submissions"
            referencedColumns: ["id"]
          },
        ]
      }
      mcp_writer_principals: {
        Row: {
          allowed_predicates: string[]
          created_at: string
          disabled: boolean
          expires_at: string | null
          id: string
          label: string
          max_proposals_per_day: number
          oauth_client_id: string
          permissions: string[]
          resource_audience: string
          subject: string
          updated_at: string
        }
        Insert: {
          allowed_predicates?: string[]
          created_at?: string
          disabled?: boolean
          expires_at?: string | null
          id?: string
          label: string
          max_proposals_per_day?: number
          oauth_client_id: string
          permissions?: string[]
          resource_audience: string
          subject: string
          updated_at?: string
        }
        Update: {
          allowed_predicates?: string[]
          created_at?: string
          disabled?: boolean
          expires_at?: string | null
          id?: string
          label?: string
          max_proposals_per_day?: number
          oauth_client_id?: string
          permissions?: string[]
          resource_audience?: string
          subject?: string
          updated_at?: string
        }
        Relationships: []
      }
      newsroom_audit_events: {
        Row: {
          created_at: string
          editor_profile_id: string
          event_hash: string
          event_type: string
          id: string
          investigation_id: string | null
          oauth_client_id: string
          object_id: string | null
          object_type: string
          payload_sha256: string
          policy_version: string
          previous_event_hash: string | null
          request_id: string | null
        }
        Insert: {
          created_at?: string
          editor_profile_id: string
          event_hash: string
          event_type: string
          id?: string
          investigation_id?: string | null
          oauth_client_id: string
          object_id?: string | null
          object_type: string
          payload_sha256: string
          policy_version?: string
          previous_event_hash?: string | null
          request_id?: string | null
        }
        Update: {
          created_at?: string
          editor_profile_id?: string
          event_hash?: string
          event_type?: string
          id?: string
          investigation_id?: string | null
          oauth_client_id?: string
          object_id?: string | null
          object_type?: string
          payload_sha256?: string
          policy_version?: string
          previous_event_hash?: string | null
          request_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "newsroom_audit_events_editor_profile_id_fkey"
            columns: ["editor_profile_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "newsroom_audit_events_investigation_id_fkey"
            columns: ["investigation_id"]
            isOneToOne: false
            referencedRelation: "investigations"
            referencedColumns: ["id"]
          },
        ]
      }
      newsroom_idempotency_records: {
        Row: {
          created_at: string
          editor_profile_id: string
          id: string
          idempotency_key: string
          operation: string
          request_sha256: string
          response: Json
        }
        Insert: {
          created_at?: string
          editor_profile_id: string
          id?: string
          idempotency_key: string
          operation: string
          request_sha256: string
          response: Json
        }
        Update: {
          created_at?: string
          editor_profile_id?: string
          id?: string
          idempotency_key?: string
          operation?: string
          request_sha256?: string
          response?: Json
        }
        Relationships: [
          {
            foreignKeyName: "newsroom_idempotency_records_editor_profile_id_fkey"
            columns: ["editor_profile_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      newsroom_jobs: {
        Row: {
          attempts: number
          available_at: string
          cancel_requested_at: string | null
          created_at: string
          id: string
          idempotency_key: string
          input: Json
          investigation_id: string | null
          job_type: string
          last_error: Json | null
          lease_expires_at: string | null
          lease_owner: string | null
          lease_token_sha256: string | null
          max_attempts: number
          owner_editor_id: string
          progress: Json
          result: Json | null
          state: string
          updated_at: string
        }
        Insert: {
          attempts?: number
          available_at?: string
          cancel_requested_at?: string | null
          created_at?: string
          id?: string
          idempotency_key: string
          input?: Json
          investigation_id?: string | null
          job_type: string
          last_error?: Json | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          lease_token_sha256?: string | null
          max_attempts?: number
          owner_editor_id: string
          progress?: Json
          result?: Json | null
          state?: string
          updated_at?: string
        }
        Update: {
          attempts?: number
          available_at?: string
          cancel_requested_at?: string | null
          created_at?: string
          id?: string
          idempotency_key?: string
          input?: Json
          investigation_id?: string | null
          job_type?: string
          last_error?: Json | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          lease_token_sha256?: string | null
          max_attempts?: number
          owner_editor_id?: string
          progress?: Json
          result?: Json | null
          state?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "newsroom_jobs_investigation_id_fkey"
            columns: ["investigation_id"]
            isOneToOne: false
            referencedRelation: "investigations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "newsroom_jobs_owner_editor_id_fkey"
            columns: ["owner_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      newsroom_outbox_events: {
        Row: {
          aggregate_id: string
          aggregate_type: string
          attempts: number
          created_at: string
          event_type: string
          id: string
          payload: Json
          published_at: string | null
        }
        Insert: {
          aggregate_id: string
          aggregate_type: string
          attempts?: number
          created_at?: string
          event_type: string
          id?: string
          payload: Json
          published_at?: string | null
        }
        Update: {
          aggregate_id?: string
          aggregate_type?: string
          attempts?: number
          created_at?: string
          event_type?: string
          id?: string
          payload?: Json
          published_at?: string | null
        }
        Relationships: []
      }
      political_events: {
        Row: {
          created_at: string
          description: string | null
          diff_added: string | null
          diff_removed: string | null
          entities: string[] | null
          event_timestamp: string
          event_type: Database["public"]["Enums"]["political_event_type"]
          evidence_count: number | null
          extraction_confidence: number | null
          extraction_model: string | null
          hash: string
          id: string
          pending_review: boolean
          politician_id: string
          raw_data: Json | null
          sentiment: Database["public"]["Enums"]["sentiment_type"] | null
          source: Database["public"]["Enums"]["data_source_type"] | null
          source_handle: string | null
          source_url: string | null
          title: string
          trust_level: number | null
          valid_from: string | null
          valid_to: string | null
        }
        Insert: {
          created_at?: string
          description?: string | null
          diff_added?: string | null
          diff_removed?: string | null
          entities?: string[] | null
          event_timestamp?: string
          event_type: Database["public"]["Enums"]["political_event_type"]
          evidence_count?: number | null
          extraction_confidence?: number | null
          extraction_model?: string | null
          hash?: string
          id?: string
          pending_review?: boolean
          politician_id: string
          raw_data?: Json | null
          sentiment?: Database["public"]["Enums"]["sentiment_type"] | null
          source?: Database["public"]["Enums"]["data_source_type"] | null
          source_handle?: string | null
          source_url?: string | null
          title: string
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Update: {
          created_at?: string
          description?: string | null
          diff_added?: string | null
          diff_removed?: string | null
          entities?: string[] | null
          event_timestamp?: string
          event_type?: Database["public"]["Enums"]["political_event_type"]
          evidence_count?: number | null
          extraction_confidence?: number | null
          extraction_model?: string | null
          hash?: string
          id?: string
          pending_review?: boolean
          politician_id?: string
          raw_data?: Json | null
          sentiment?: Database["public"]["Enums"]["sentiment_type"] | null
          source?: Database["public"]["Enums"]["data_source_type"] | null
          source_handle?: string | null
          source_url?: string | null
          title?: string
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "political_events_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "political_events_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "political_events_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      politician_associations: {
        Row: {
          associate_id: string
          context: string | null
          created_at: string
          id: string
          is_domestic: boolean
          politician_id: string
          relationship_type: string
          strength: number
        }
        Insert: {
          associate_id: string
          context?: string | null
          created_at?: string
          id?: string
          is_domestic?: boolean
          politician_id: string
          relationship_type?: string
          strength?: number
        }
        Update: {
          associate_id?: string
          context?: string | null
          created_at?: string
          id?: string
          is_domestic?: boolean
          politician_id?: string
          relationship_type?: string
          strength?: number
        }
        Relationships: [
          {
            foreignKeyName: "politician_associations_associate_id_fkey"
            columns: ["associate_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "politician_associations_associate_id_fkey"
            columns: ["associate_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "politician_associations_associate_id_fkey"
            columns: ["associate_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "politician_associations_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "politician_associations_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "politician_associations_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      politician_finances: {
        Row: {
          annual_salary: number | null
          created_at: string
          currency: string | null
          declaration_year: number | null
          declared_assets: number | null
          declared_debt: number | null
          id: string
          notes: string | null
          politician_id: string
          property_value: number | null
          salary_source: string | null
          side_income: number | null
          updated_at: string
        }
        Insert: {
          annual_salary?: number | null
          created_at?: string
          currency?: string | null
          declaration_year?: number | null
          declared_assets?: number | null
          declared_debt?: number | null
          id?: string
          notes?: string | null
          politician_id: string
          property_value?: number | null
          salary_source?: string | null
          side_income?: number | null
          updated_at?: string
        }
        Update: {
          annual_salary?: number | null
          created_at?: string
          currency?: string | null
          declaration_year?: number | null
          declared_assets?: number | null
          declared_debt?: number | null
          id?: string
          notes?: string | null
          politician_id?: string
          property_value?: number | null
          salary_source?: string | null
          side_income?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "politician_finances_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "politician_finances_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "politician_finances_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      politician_investments: {
        Row: {
          company_name: string
          created_at: string
          currency: string | null
          disclosure_date: string | null
          estimated_value: number | null
          id: string
          investment_type: string
          is_active: boolean | null
          notes: string | null
          politician_id: string
          sector: string | null
        }
        Insert: {
          company_name: string
          created_at?: string
          currency?: string | null
          disclosure_date?: string | null
          estimated_value?: number | null
          id?: string
          investment_type?: string
          is_active?: boolean | null
          notes?: string | null
          politician_id: string
          sector?: string | null
        }
        Update: {
          company_name?: string
          created_at?: string
          currency?: string | null
          disclosure_date?: string | null
          estimated_value?: number | null
          id?: string
          investment_type?: string
          is_active?: boolean | null
          notes?: string | null
          politician_id?: string
          sector?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "politician_investments_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "politician_investments_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "politician_investments_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      politician_positions: {
        Row: {
          created_at: string
          data_source: string | null
          defense_priority: number | null
          economic_score: number | null
          economy_priority: number | null
          education_priority: number | null
          environment_priority: number | null
          environmental_score: number | null
          eu_integration_score: number | null
          healthcare_priority: number | null
          id: string
          ideology_label: string | null
          immigration_score: number | null
          justice_priority: number | null
          key_positions: Json | null
          politician_id: string
          science_priority: number | null
          social_score: number | null
          social_welfare_priority: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          data_source?: string | null
          defense_priority?: number | null
          economic_score?: number | null
          economy_priority?: number | null
          education_priority?: number | null
          environment_priority?: number | null
          environmental_score?: number | null
          eu_integration_score?: number | null
          healthcare_priority?: number | null
          id?: string
          ideology_label?: string | null
          immigration_score?: number | null
          justice_priority?: number | null
          key_positions?: Json | null
          politician_id: string
          science_priority?: number | null
          social_score?: number | null
          social_welfare_priority?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          data_source?: string | null
          defense_priority?: number | null
          economic_score?: number | null
          economy_priority?: number | null
          education_priority?: number | null
          environment_priority?: number | null
          environmental_score?: number | null
          eu_integration_score?: number | null
          healthcare_priority?: number | null
          id?: string
          ideology_label?: string | null
          immigration_score?: number | null
          justice_priority?: number | null
          key_positions?: Json | null
          politician_id?: string
          science_priority?: number | null
          social_score?: number | null
          social_welfare_priority?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "politician_positions_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: true
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "politician_positions_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: true
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "politician_positions_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: true
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      politicians: {
        Row: {
          biography: string | null
          birth_year: number | null
          committees: string[] | null
          continent: string | null
          country_code: string
          country_name: string
          created_at: string
          data_source: Database["public"]["Enums"]["data_source_type"] | null
          enriched_at: string | null
          entity_id: string | null
          external_id: string | null
          id: string
          in_office_since: string | null
          jurisdiction: string | null
          name: string
          party_abbreviation: string | null
          party_name: string | null
          photo_url: string | null
          role: string | null
          source_attribution: Json
          source_url: string | null
          twitter_handle: string | null
          updated_at: string
          wikipedia_data: Json | null
          wikipedia_image_url: string | null
          wikipedia_summary: string | null
          wikipedia_url: string | null
        }
        Insert: {
          biography?: string | null
          birth_year?: number | null
          committees?: string[] | null
          continent?: string | null
          country_code: string
          country_name: string
          created_at?: string
          data_source?: Database["public"]["Enums"]["data_source_type"] | null
          enriched_at?: string | null
          entity_id?: string | null
          external_id?: string | null
          id?: string
          in_office_since?: string | null
          jurisdiction?: string | null
          name: string
          party_abbreviation?: string | null
          party_name?: string | null
          photo_url?: string | null
          role?: string | null
          source_attribution?: Json
          source_url?: string | null
          twitter_handle?: string | null
          updated_at?: string
          wikipedia_data?: Json | null
          wikipedia_image_url?: string | null
          wikipedia_summary?: string | null
          wikipedia_url?: string | null
        }
        Update: {
          biography?: string | null
          birth_year?: number | null
          committees?: string[] | null
          continent?: string | null
          country_code?: string
          country_name?: string
          created_at?: string
          data_source?: Database["public"]["Enums"]["data_source_type"] | null
          enriched_at?: string | null
          entity_id?: string | null
          external_id?: string | null
          id?: string
          in_office_since?: string | null
          jurisdiction?: string | null
          name?: string
          party_abbreviation?: string | null
          party_name?: string | null
          photo_url?: string | null
          role?: string | null
          source_attribution?: Json
          source_url?: string | null
          twitter_handle?: string | null
          updated_at?: string
          wikipedia_data?: Json | null
          wikipedia_image_url?: string | null
          wikipedia_summary?: string | null
          wikipedia_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "politicians_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      proposal_vote_events: {
        Row: {
          absent_count: number | null
          abstain_count: number | null
          against_count: number | null
          chamber: string | null
          created_at: string
          for_count: number | null
          happened_at: string | null
          id: string
          proposal_id: string
          quorum_reached: boolean | null
          quorum_required: number | null
          result: string | null
          source_event_id: string
          source_payload: Json
          source_url: string | null
          total_cast: number | null
          total_eligible: number | null
          updated_at: string
          vote_method: string | null
        }
        Insert: {
          absent_count?: number | null
          abstain_count?: number | null
          against_count?: number | null
          chamber?: string | null
          created_at?: string
          for_count?: number | null
          happened_at?: string | null
          id?: string
          proposal_id: string
          quorum_reached?: boolean | null
          quorum_required?: number | null
          result?: string | null
          source_event_id: string
          source_payload?: Json
          source_url?: string | null
          total_cast?: number | null
          total_eligible?: number | null
          updated_at?: string
          vote_method?: string | null
        }
        Update: {
          absent_count?: number | null
          abstain_count?: number | null
          against_count?: number | null
          chamber?: string | null
          created_at?: string
          for_count?: number | null
          happened_at?: string | null
          id?: string
          proposal_id?: string
          quorum_reached?: boolean | null
          quorum_required?: number | null
          result?: string | null
          source_event_id?: string
          source_payload?: Json
          source_url?: string | null
          total_cast?: number | null
          total_eligible?: number | null
          updated_at?: string
          vote_method?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "proposal_vote_events_proposal_id_fkey"
            columns: ["proposal_id"]
            isOneToOne: false
            referencedRelation: "proposals"
            referencedColumns: ["id"]
          },
        ]
      }
      proposal_vote_groups: {
        Row: {
          absent_count: number | null
          abstain_count: number | null
          against_count: number | null
          created_at: string
          event_id: string
          for_count: number | null
          group_name: string
          group_type: string
          id: string
          proposal_id: string
          source_group_id: string
          source_payload: Json
          updated_at: string
        }
        Insert: {
          absent_count?: number | null
          abstain_count?: number | null
          against_count?: number | null
          created_at?: string
          event_id: string
          for_count?: number | null
          group_name: string
          group_type: string
          id?: string
          proposal_id: string
          source_group_id: string
          source_payload?: Json
          updated_at?: string
        }
        Update: {
          absent_count?: number | null
          abstain_count?: number | null
          against_count?: number | null
          created_at?: string
          event_id?: string
          for_count?: number | null
          group_name?: string
          group_type?: string
          id?: string
          proposal_id?: string
          source_group_id?: string
          source_payload?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "proposal_vote_groups_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "proposal_vote_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "proposal_vote_groups_proposal_id_fkey"
            columns: ["proposal_id"]
            isOneToOne: false
            referencedRelation: "proposals"
            referencedColumns: ["id"]
          },
        ]
      }
      proposal_vote_records: {
        Row: {
          confidence: number | null
          created_at: string
          event_id: string
          id: string
          party: string | null
          politician_id: string | null
          proposal_id: string
          source_payload: Json
          source_record_id: string
          updated_at: string
          vote_position: string
          voter_name: string
        }
        Insert: {
          confidence?: number | null
          created_at?: string
          event_id: string
          id?: string
          party?: string | null
          politician_id?: string | null
          proposal_id: string
          source_payload?: Json
          source_record_id: string
          updated_at?: string
          vote_position: string
          voter_name: string
        }
        Update: {
          confidence?: number | null
          created_at?: string
          event_id?: string
          id?: string
          party?: string | null
          politician_id?: string | null
          proposal_id?: string
          source_payload?: Json
          source_record_id?: string
          updated_at?: string
          vote_position?: string
          voter_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "proposal_vote_records_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "proposal_vote_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "proposal_vote_records_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "proposal_vote_records_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "proposal_vote_records_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "proposal_vote_records_proposal_id_fkey"
            columns: ["proposal_id"]
            isOneToOne: false
            referencedRelation: "proposals"
            referencedColumns: ["id"]
          },
        ]
      }
      proposals: {
        Row: {
          affected_laws: string[] | null
          country_code: string
          country_name: string
          created_at: string
          data_source: string
          entity_id: string | null
          evidence_count: number | null
          id: string
          jurisdiction: string
          official_title: string | null
          policy_area: string | null
          proposal_type: string
          source_url: string | null
          sponsors: string[] | null
          status: string
          submitted_date: string
          summary: string | null
          title: string
          updated_at: string
          vote_date: string | null
        }
        Insert: {
          affected_laws?: string[] | null
          country_code?: string
          country_name?: string
          created_at?: string
          data_source?: string
          entity_id?: string | null
          evidence_count?: number | null
          id?: string
          jurisdiction?: string
          official_title?: string | null
          policy_area?: string | null
          proposal_type?: string
          source_url?: string | null
          sponsors?: string[] | null
          status?: string
          submitted_date?: string
          summary?: string | null
          title: string
          updated_at?: string
          vote_date?: string | null
        }
        Update: {
          affected_laws?: string[] | null
          country_code?: string
          country_name?: string
          created_at?: string
          data_source?: string
          entity_id?: string | null
          evidence_count?: number | null
          id?: string
          jurisdiction?: string
          official_title?: string | null
          policy_area?: string | null
          proposal_type?: string
          source_url?: string | null
          sponsors?: string[] | null
          status?: string
          submitted_date?: string
          summary?: string | null
          title?: string
          updated_at?: string
          vote_date?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "proposals_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      public_affiliations: {
        Row: {
          affiliation_actor_id: string | null
          affiliation_entity_id: string | null
          affiliation_label: string
          affiliation_type: string
          claim_text: string | null
          confidence: number | null
          content_hash: string
          created_at: string
          data_source: string
          fetched_at: string
          id: string
          raw_data: Json
          review_status: string
          reviewed_at: string | null
          reviewed_by: string | null
          source_title: string | null
          source_url: string
          subject_actor_id: string | null
          subject_politician_id: string | null
          trust_level: number | null
          updated_at: string
          visible: boolean
        }
        Insert: {
          affiliation_actor_id?: string | null
          affiliation_entity_id?: string | null
          affiliation_label: string
          affiliation_type: string
          claim_text?: string | null
          confidence?: number | null
          content_hash?: string
          created_at?: string
          data_source: string
          fetched_at?: string
          id?: string
          raw_data?: Json
          review_status?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          source_title?: string | null
          source_url: string
          subject_actor_id?: string | null
          subject_politician_id?: string | null
          trust_level?: number | null
          updated_at?: string
          visible?: boolean
        }
        Update: {
          affiliation_actor_id?: string | null
          affiliation_entity_id?: string | null
          affiliation_label?: string
          affiliation_type?: string
          claim_text?: string | null
          confidence?: number | null
          content_hash?: string
          created_at?: string
          data_source?: string
          fetched_at?: string
          id?: string
          raw_data?: Json
          review_status?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          source_title?: string | null
          source_url?: string
          subject_actor_id?: string | null
          subject_politician_id?: string | null
          trust_level?: number | null
          updated_at?: string
          visible?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "public_affiliations_affiliation_actor_id_fkey"
            columns: ["affiliation_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_affiliation_entity_id_fkey"
            columns: ["affiliation_entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_actor_id_fkey"
            columns: ["subject_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_politician_id_fkey"
            columns: ["subject_politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_politician_id_fkey"
            columns: ["subject_politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_politician_id_fkey"
            columns: ["subject_politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      public_assertion_projections: {
        Row: {
          active: boolean
          assertion_id: string
          canonical_version: number
          evidence_locator: Json
          evidence_redistribution: string
          object_entity_id: string | null
          object_value: Json | null
          policy_version: string
          predicate: string
          public_rendering: string
          published_at: string
          publisher_name: string
          source_record_id: string | null
          source_uri: string | null
          subject_entity_id: string
          superseded_at: string | null
          valid_from: string | null
          valid_to: string | null
        }
        Insert: {
          active?: boolean
          assertion_id: string
          canonical_version: number
          evidence_locator: Json
          evidence_redistribution: string
          object_entity_id?: string | null
          object_value?: Json | null
          policy_version: string
          predicate: string
          public_rendering: string
          published_at: string
          publisher_name: string
          source_record_id?: string | null
          source_uri?: string | null
          subject_entity_id: string
          superseded_at?: string | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Update: {
          active?: boolean
          assertion_id?: string
          canonical_version?: number
          evidence_locator?: Json
          evidence_redistribution?: string
          object_entity_id?: string | null
          object_value?: Json | null
          policy_version?: string
          predicate?: string
          public_rendering?: string
          published_at?: string
          publisher_name?: string
          source_record_id?: string | null
          source_uri?: string | null
          subject_entity_id?: string
          superseded_at?: string | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "public_assertion_projections_assertion_id_fkey"
            columns: ["assertion_id"]
            isOneToOne: true
            referencedRelation: "published_assertion_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_assertion_projections_object_entity_id_fkey"
            columns: ["object_entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_assertion_projections_subject_entity_id_fkey"
            columns: ["subject_entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      public_office_compensation: {
        Row: {
          amount: number
          annual_amount: number
          annual_amount_eur: number | null
          chamber_id: string | null
          country_code: string
          country_name: string
          created_at: string
          currency: string
          date_to: string | null
          effective_date: string
          id: string
          jurisdiction: string
          notes: string | null
          office_title: string
          office_type: string
          period: string
          raw_data: Json
          role_patterns: string[]
          source_label: string
          source_type: string
          source_url: string
          trust_level: number
          updated_at: string
          year: number
        }
        Insert: {
          amount: number
          annual_amount: number
          annual_amount_eur?: number | null
          chamber_id?: string | null
          country_code: string
          country_name: string
          created_at?: string
          currency: string
          date_to?: string | null
          effective_date: string
          id?: string
          jurisdiction?: string
          notes?: string | null
          office_title: string
          office_type: string
          period?: string
          raw_data?: Json
          role_patterns?: string[]
          source_label: string
          source_type?: string
          source_url: string
          trust_level?: number
          updated_at?: string
          year: number
        }
        Update: {
          amount?: number
          annual_amount?: number
          annual_amount_eur?: number | null
          chamber_id?: string | null
          country_code?: string
          country_name?: string
          created_at?: string
          currency?: string
          date_to?: string | null
          effective_date?: string
          id?: string
          jurisdiction?: string
          notes?: string | null
          office_title?: string
          office_type?: string
          period?: string
          raw_data?: Json
          role_patterns?: string[]
          source_label?: string
          source_type?: string
          source_url?: string
          trust_level?: number
          updated_at?: string
          year?: number
        }
        Relationships: []
      }
      publication_canonical_state: {
        Row: {
          canonical_version: number
          last_changeset_id: string | null
          policy_revision: number
          singleton: boolean
          updated_at: string
        }
        Insert: {
          canonical_version?: number
          last_changeset_id?: string | null
          policy_revision?: number
          singleton?: boolean
          updated_at?: string
        }
        Update: {
          canonical_version?: number
          last_changeset_id?: string | null
          policy_revision?: number
          singleton?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "publication_last_changeset_fk"
            columns: ["last_changeset_id"]
            isOneToOne: false
            referencedRelation: "publication_changesets"
            referencedColumns: ["id"]
          },
        ]
      }
      publication_change_items: {
        Row: {
          assertion_kind: string
          changeset_id: string
          created_at: string
          evidence_locator: Json
          evidence_version_id: string
          id: string
          item_sha256: string
          object_entity_id: string | null
          object_value: Json | null
          operation: string
          ordinal: number
          predicate: string
          public_rendering: string
          subject_entity_id: string
          supersedes_assertion_id: string | null
          valid_from: string | null
          valid_to: string | null
        }
        Insert: {
          assertion_kind: string
          changeset_id: string
          created_at?: string
          evidence_locator: Json
          evidence_version_id: string
          id?: string
          item_sha256: string
          object_entity_id?: string | null
          object_value?: Json | null
          operation: string
          ordinal: number
          predicate: string
          public_rendering: string
          subject_entity_id: string
          supersedes_assertion_id?: string | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Update: {
          assertion_kind?: string
          changeset_id?: string
          created_at?: string
          evidence_locator?: Json
          evidence_version_id?: string
          id?: string
          item_sha256?: string
          object_entity_id?: string | null
          object_value?: Json | null
          operation?: string
          ordinal?: number
          predicate?: string
          public_rendering?: string
          subject_entity_id?: string
          supersedes_assertion_id?: string | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "publication_change_items_changeset_id_fkey"
            columns: ["changeset_id"]
            isOneToOne: false
            referencedRelation: "publication_changesets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publication_change_items_evidence_version_id_fkey"
            columns: ["evidence_version_id"]
            isOneToOne: false
            referencedRelation: "investigation_evidence_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publication_change_items_object_entity_id_fkey"
            columns: ["object_entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publication_change_items_subject_entity_id_fkey"
            columns: ["subject_entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publication_item_supersedes_fk"
            columns: ["supersedes_assertion_id"]
            isOneToOne: false
            referencedRelation: "published_assertion_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      publication_changesets: {
        Row: {
          content_sha256: string
          created_at: string
          created_by_editor_id: string
          id: string
          investigation_id: string
          preview_canonical_version: number | null
          preview_policy_revision: number | null
          preview_reasons: Json
          preview_sha256: string | null
          published_at: string | null
          published_by_editor_id: string | null
          publisher_name_snapshot: string | null
          rationale: string
          requires_review: boolean | null
          status: string
          title: string
          updated_at: string
        }
        Insert: {
          content_sha256: string
          created_at?: string
          created_by_editor_id: string
          id?: string
          investigation_id: string
          preview_canonical_version?: number | null
          preview_policy_revision?: number | null
          preview_reasons?: Json
          preview_sha256?: string | null
          published_at?: string | null
          published_by_editor_id?: string | null
          publisher_name_snapshot?: string | null
          rationale: string
          requires_review?: boolean | null
          status?: string
          title: string
          updated_at?: string
        }
        Update: {
          content_sha256?: string
          created_at?: string
          created_by_editor_id?: string
          id?: string
          investigation_id?: string
          preview_canonical_version?: number | null
          preview_policy_revision?: number | null
          preview_reasons?: Json
          preview_sha256?: string | null
          published_at?: string | null
          published_by_editor_id?: string | null
          publisher_name_snapshot?: string | null
          rationale?: string
          requires_review?: boolean | null
          status?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "publication_changesets_created_by_editor_id_fkey"
            columns: ["created_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publication_changesets_investigation_id_fkey"
            columns: ["investigation_id"]
            isOneToOne: false
            referencedRelation: "investigations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publication_changesets_published_by_editor_id_fkey"
            columns: ["published_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      publication_disputes: {
        Row: {
          assertion_id: string
          blocking: boolean
          created_at: string
          created_by_editor_id: string
          evidence_uri: string | null
          id: string
          reason: string
          resolution_notes: string | null
          resolved_at: string | null
          resolved_by_editor_id: string | null
          state: string
        }
        Insert: {
          assertion_id: string
          blocking?: boolean
          created_at?: string
          created_by_editor_id: string
          evidence_uri?: string | null
          id?: string
          reason: string
          resolution_notes?: string | null
          resolved_at?: string | null
          resolved_by_editor_id?: string | null
          state?: string
        }
        Update: {
          assertion_id?: string
          blocking?: boolean
          created_at?: string
          created_by_editor_id?: string
          evidence_uri?: string | null
          id?: string
          reason?: string
          resolution_notes?: string | null
          resolved_at?: string | null
          resolved_by_editor_id?: string | null
          state?: string
        }
        Relationships: [
          {
            foreignKeyName: "publication_disputes_assertion_id_fkey"
            columns: ["assertion_id"]
            isOneToOne: false
            referencedRelation: "published_assertion_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publication_disputes_created_by_editor_id_fkey"
            columns: ["created_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publication_disputes_resolved_by_editor_id_fkey"
            columns: ["resolved_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      publication_predicate_policies: {
        Row: {
          contradiction_mode: string
          created_at: string
          direct_publish_eligible: boolean
          human_rendering: string
          object_kinds: string[]
          policy_version: string
          predicate: string
          subject_kinds: string[]
          updated_at: string
        }
        Insert: {
          contradiction_mode?: string
          created_at?: string
          direct_publish_eligible?: boolean
          human_rendering: string
          object_kinds?: string[]
          policy_version: string
          predicate: string
          subject_kinds?: string[]
          updated_at?: string
        }
        Update: {
          contradiction_mode?: string
          created_at?: string
          direct_publish_eligible?: boolean
          human_rendering?: string
          object_kinds?: string[]
          policy_version?: string
          predicate?: string
          subject_kinds?: string[]
          updated_at?: string
        }
        Relationships: []
      }
      publication_reviews: {
        Row: {
          changeset_id: string
          created_at: string
          decision: string
          id: string
          notes: string
          policy_version: string
          preview_sha256: string
          reviewer_editor_id: string
        }
        Insert: {
          changeset_id: string
          created_at?: string
          decision: string
          id?: string
          notes: string
          policy_version?: string
          preview_sha256: string
          reviewer_editor_id: string
        }
        Update: {
          changeset_id?: string
          created_at?: string
          decision?: string
          id?: string
          notes?: string
          policy_version?: string
          preview_sha256?: string
          reviewer_editor_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "publication_reviews_changeset_id_fkey"
            columns: ["changeset_id"]
            isOneToOne: false
            referencedRelation: "publication_changesets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "publication_reviews_reviewer_editor_id_fkey"
            columns: ["reviewer_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      publication_source_hosts: {
        Row: {
          enabled: boolean
          hostname: string
          id: string
          policy_version: string
          reviewed_at: string
          reviewed_by: string
          source_type: string
        }
        Insert: {
          enabled?: boolean
          hostname: string
          id?: string
          policy_version: string
          reviewed_at: string
          reviewed_by: string
          source_type: string
        }
        Update: {
          enabled?: boolean
          hostname?: string
          id?: string
          policy_version?: string
          reviewed_at?: string
          reviewed_by?: string
          source_type?: string
        }
        Relationships: []
      }
      published_assertion_versions: {
        Row: {
          assertion_kind: string
          canonical_version: number
          change_item_id: string
          changeset_id: string
          evidence_locator: Json
          evidence_version_id: string
          id: string
          object_entity_id: string | null
          object_value: Json | null
          policy_version: string
          predicate: string
          public_rendering: string
          published_at: string
          published_by_editor_id: string
          published_by_name: string
          state: string
          subject_entity_id: string
          supersedes_assertion_id: string | null
          valid_from: string | null
          valid_to: string | null
        }
        Insert: {
          assertion_kind: string
          canonical_version: number
          change_item_id: string
          changeset_id: string
          evidence_locator: Json
          evidence_version_id: string
          id?: string
          object_entity_id?: string | null
          object_value?: Json | null
          policy_version: string
          predicate: string
          public_rendering: string
          published_at?: string
          published_by_editor_id: string
          published_by_name: string
          state?: string
          subject_entity_id: string
          supersedes_assertion_id?: string | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Update: {
          assertion_kind?: string
          canonical_version?: number
          change_item_id?: string
          changeset_id?: string
          evidence_locator?: Json
          evidence_version_id?: string
          id?: string
          object_entity_id?: string | null
          object_value?: Json | null
          policy_version?: string
          predicate?: string
          public_rendering?: string
          published_at?: string
          published_by_editor_id?: string
          published_by_name?: string
          state?: string
          subject_entity_id?: string
          supersedes_assertion_id?: string | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "published_assertion_versions_change_item_id_fkey"
            columns: ["change_item_id"]
            isOneToOne: true
            referencedRelation: "publication_change_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "published_assertion_versions_changeset_id_fkey"
            columns: ["changeset_id"]
            isOneToOne: false
            referencedRelation: "publication_changesets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "published_assertion_versions_evidence_version_id_fkey"
            columns: ["evidence_version_id"]
            isOneToOne: false
            referencedRelation: "investigation_evidence_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "published_assertion_versions_object_entity_id_fkey"
            columns: ["object_entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "published_assertion_versions_published_by_editor_id_fkey"
            columns: ["published_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "published_assertion_versions_subject_entity_id_fkey"
            columns: ["subject_entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "published_assertion_versions_supersedes_assertion_id_fkey"
            columns: ["supersedes_assertion_id"]
            isOneToOne: false
            referencedRelation: "published_assertion_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      raw_news_articles: {
        Row: {
          body_content_hash: string | null
          body_fetched_at: string | null
          body_license_note: string | null
          body_text: string | null
          candidate_entity_ids: string[]
          candidate_politician_ids: string[]
          fetched_at: string
          id: string
          language: string | null
          outlet_country: string | null
          outlet_id: string
          outlet_tier: number
          processed_at: string | null
          processing_error: string | null
          published_at: string | null
          raw_payload: Json
          source_id: string | null
          summary: string | null
          title: string
          url: string
        }
        Insert: {
          body_content_hash?: string | null
          body_fetched_at?: string | null
          body_license_note?: string | null
          body_text?: string | null
          candidate_entity_ids?: string[]
          candidate_politician_ids?: string[]
          fetched_at?: string
          id?: string
          language?: string | null
          outlet_country?: string | null
          outlet_id: string
          outlet_tier?: number
          processed_at?: string | null
          processing_error?: string | null
          published_at?: string | null
          raw_payload?: Json
          source_id?: string | null
          summary?: string | null
          title: string
          url: string
        }
        Update: {
          body_content_hash?: string | null
          body_fetched_at?: string | null
          body_license_note?: string | null
          body_text?: string | null
          candidate_entity_ids?: string[]
          candidate_politician_ids?: string[]
          fetched_at?: string
          id?: string
          language?: string | null
          outlet_country?: string | null
          outlet_id?: string
          outlet_tier?: number
          processed_at?: string | null
          processing_error?: string | null
          published_at?: string | null
          raw_payload?: Json
          source_id?: string | null
          summary?: string | null
          title?: string
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "raw_news_articles_source_id_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "sources"
            referencedColumns: ["id"]
          },
        ]
      }
      raw_tweets: {
        Row: {
          archive_source: string
          body: string
          fetched_at: string
          handle: string
          id: string
          in_reply_to: string | null
          lang: string | null
          politician_id: string | null
          posted_at: string | null
          processed_at: string | null
          retweet_of: string | null
          source_url: string | null
          tweet_id: string
        }
        Insert: {
          archive_source: string
          body: string
          fetched_at?: string
          handle: string
          id?: string
          in_reply_to?: string | null
          lang?: string | null
          politician_id?: string | null
          posted_at?: string | null
          processed_at?: string | null
          retweet_of?: string | null
          source_url?: string | null
          tweet_id: string
        }
        Update: {
          archive_source?: string
          body?: string
          fetched_at?: string
          handle?: string
          id?: string
          in_reply_to?: string | null
          lang?: string | null
          politician_id?: string | null
          posted_at?: string | null
          processed_at?: string | null
          retweet_of?: string | null
          source_url?: string | null
          tweet_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "raw_tweets_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "raw_tweets_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "raw_tweets_politician_id_fkey"
            columns: ["politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      relationships: {
        Row: {
          context: string | null
          data_source: string
          id: string
          object_id: string
          observed_at: string
          pending_review: boolean
          predicate: string
          role: string | null
          source_url: string | null
          strength: number | null
          subject_id: string
          trust_level: number | null
          valid_from: string | null
          valid_to: string | null
        }
        Insert: {
          context?: string | null
          data_source: string
          id?: string
          object_id: string
          observed_at?: string
          pending_review?: boolean
          predicate: string
          role?: string | null
          source_url?: string | null
          strength?: number | null
          subject_id: string
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Update: {
          context?: string | null
          data_source?: string
          id?: string
          object_id?: string
          observed_at?: string
          pending_review?: boolean
          predicate?: string
          role?: string | null
          source_url?: string | null
          strength?: number | null
          subject_id?: string
          trust_level?: number | null
          valid_from?: string | null
          valid_to?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "relationships_object_id_fkey"
            columns: ["object_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "relationships_subject_id_fkey"
            columns: ["subject_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
        ]
      }
      review_queue: {
        Row: {
          created_at: string
          decision: string
          id: string
          reviewed_at: string | null
          reviewed_by: string | null
          reviewer_notes: string | null
          target_id: string
          target_table: string
        }
        Insert: {
          created_at?: string
          decision: string
          id?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          reviewer_notes?: string | null
          target_id: string
          target_table: string
        }
        Update: {
          created_at?: string
          decision?: string
          id?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          reviewer_notes?: string | null
          target_id?: string
          target_table?: string
        }
        Relationships: []
      }
      scrape_runs: {
        Row: {
          completed_at: string | null
          duration_seconds: number | null
          error_message: string | null
          id: string
          parent_run_id: string | null
          records_created: number | null
          records_fetched: number | null
          records_updated: number | null
          source_id: string | null
          source_type: Database["public"]["Enums"]["data_source_type"]
          started_at: string
          status: string
        }
        Insert: {
          completed_at?: string | null
          duration_seconds?: number | null
          error_message?: string | null
          id?: string
          parent_run_id?: string | null
          records_created?: number | null
          records_fetched?: number | null
          records_updated?: number | null
          source_id?: string | null
          source_type: Database["public"]["Enums"]["data_source_type"]
          started_at?: string
          status?: string
        }
        Update: {
          completed_at?: string | null
          duration_seconds?: number | null
          error_message?: string | null
          id?: string
          parent_run_id?: string | null
          records_created?: number | null
          records_fetched?: number | null
          records_updated?: number | null
          source_id?: string | null
          source_type?: Database["public"]["Enums"]["data_source_type"]
          started_at?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "scrape_runs_parent_run_id_fkey"
            columns: ["parent_run_id"]
            isOneToOne: false
            referencedRelation: "scrape_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scrape_runs_source_id_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "data_sources"
            referencedColumns: ["id"]
          },
        ]
      }
      sources: {
        Row: {
          content_hash: string | null
          data_source: string
          fetched_at: string
          id: string
          mime_type: string | null
          published_at: string | null
          publisher: string | null
          title: string | null
          url: string
        }
        Insert: {
          content_hash?: string | null
          data_source: string
          fetched_at?: string
          id?: string
          mime_type?: string | null
          published_at?: string | null
          publisher?: string | null
          title?: string | null
          url: string
        }
        Update: {
          content_hash?: string | null
          data_source?: string
          fetched_at?: string
          id?: string
          mime_type?: string | null
          published_at?: string | null
          publisher?: string | null
          title?: string | null
          url?: string
        }
        Relationships: []
      }
      sync_plan_items: {
        Row: {
          action: string
          byte_size: number
          detail: Json
          id: string
          local_object_id: string | null
          local_object_type: string | null
          remote_id: string
          remote_revision: string | null
          sync_plan_id: string
        }
        Insert: {
          action: string
          byte_size?: number
          detail?: Json
          id?: string
          local_object_id?: string | null
          local_object_type?: string | null
          remote_id: string
          remote_revision?: string | null
          sync_plan_id: string
        }
        Update: {
          action?: string
          byte_size?: number
          detail?: Json
          id?: string
          local_object_id?: string | null
          local_object_type?: string | null
          remote_id?: string
          remote_revision?: string | null
          sync_plan_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sync_plan_items_sync_plan_id_fkey"
            columns: ["sync_plan_id"]
            isOneToOne: false
            referencedRelation: "sync_plans"
            referencedColumns: ["id"]
          },
        ]
      }
      sync_plans: {
        Row: {
          connector_account_id: string
          connector_cursor_sha256: string | null
          connector_version: number | null
          consumed_at: string | null
          created_at: string
          created_by_editor_id: string
          direction: string
          estimated_bytes: number
          expires_at: string
          id: string
          plan_hash: string
          requested_permissions: string[]
          summary: Json
        }
        Insert: {
          connector_account_id: string
          connector_cursor_sha256?: string | null
          connector_version?: number | null
          consumed_at?: string | null
          created_at?: string
          created_by_editor_id: string
          direction: string
          estimated_bytes?: number
          expires_at: string
          id?: string
          plan_hash: string
          requested_permissions?: string[]
          summary: Json
        }
        Update: {
          connector_account_id?: string
          connector_cursor_sha256?: string | null
          connector_version?: number | null
          consumed_at?: string | null
          created_at?: string
          created_by_editor_id?: string
          direction?: string
          estimated_bytes?: number
          expires_at?: string
          id?: string
          plan_hash?: string
          requested_permissions?: string[]
          summary?: Json
        }
        Relationships: [
          {
            foreignKeyName: "sync_plans_connector_account_id_fkey"
            columns: ["connector_account_id"]
            isOneToOne: false
            referencedRelation: "connector_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sync_plans_created_by_editor_id_fkey"
            columns: ["created_by_editor_id"]
            isOneToOne: false
            referencedRelation: "editor_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      influence_registry_overview: {
        Row: {
          actors_total: number | null
          clients_total: number | null
          companies_total: number | null
          contacts_total: number | null
          filings_total: number | null
          money_rows_total: number | null
          recorded_amount_total: number | null
        }
        Relationships: []
      }
      politician_current_office_compensation: {
        Row: {
          amount: number | null
          annual_amount: number | null
          annual_amount_eur: number | null
          chamber_id: string | null
          country_code: string | null
          country_name: string | null
          created_at: string | null
          currency: string | null
          date_to: string | null
          effective_date: string | null
          id: string | null
          jurisdiction: string | null
          notes: string | null
          office_title: string | null
          office_type: string | null
          period: string | null
          politician_country_code: string | null
          politician_id: string | null
          politician_jurisdiction: string | null
          politician_name: string | null
          politician_role: string | null
          raw_data: Json | null
          role_patterns: string[] | null
          source_label: string | null
          source_type: string | null
          source_url: string | null
          trust_level: number | null
          updated_at: string | null
          year: number | null
        }
        Relationships: []
      }
      politician_data_observatory_overview: {
        Row: {
          birth_year: number | null
          country_code: string | null
          country_name: string | null
          enriched_at: string | null
          has_biography: boolean | null
          has_photo: boolean | null
          id: string | null
          jurisdiction: string | null
          name: string | null
          party_abbreviation: string | null
          party_name: string | null
          role: string | null
          twitter_handle: string | null
          wikipedia_url: string | null
        }
        Insert: {
          birth_year?: number | null
          country_code?: string | null
          country_name?: string | null
          enriched_at?: string | null
          has_biography?: never
          has_photo?: never
          id?: string | null
          jurisdiction?: string | null
          name?: string | null
          party_abbreviation?: string | null
          party_name?: string | null
          role?: string | null
          twitter_handle?: string | null
          wikipedia_url?: string | null
        }
        Update: {
          birth_year?: number | null
          country_code?: string | null
          country_name?: string | null
          enriched_at?: string | null
          has_biography?: never
          has_photo?: never
          id?: string | null
          jurisdiction?: string | null
          name?: string | null
          party_abbreviation?: string | null
          party_name?: string | null
          role?: string | null
          twitter_handle?: string | null
          wikipedia_url?: string | null
        }
        Relationships: []
      }
      public_affiliations_visible: {
        Row: {
          affiliation_actor_id: string | null
          affiliation_entity_id: string | null
          affiliation_label: string | null
          affiliation_type: string | null
          claim_text: string | null
          confidence: number | null
          content_hash: string | null
          created_at: string | null
          data_source: string | null
          fetched_at: string | null
          id: string | null
          raw_data: Json | null
          review_status: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          source_title: string | null
          source_url: string | null
          subject_actor_id: string | null
          subject_politician_id: string | null
          trust_level: number | null
          updated_at: string | null
          visible: boolean | null
        }
        Insert: {
          affiliation_actor_id?: string | null
          affiliation_entity_id?: string | null
          affiliation_label?: string | null
          affiliation_type?: string | null
          claim_text?: string | null
          confidence?: number | null
          content_hash?: string | null
          created_at?: string | null
          data_source?: string | null
          fetched_at?: string | null
          id?: string | null
          raw_data?: Json | null
          review_status?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          source_title?: string | null
          source_url?: string | null
          subject_actor_id?: string | null
          subject_politician_id?: string | null
          trust_level?: number | null
          updated_at?: string | null
          visible?: boolean | null
        }
        Update: {
          affiliation_actor_id?: string | null
          affiliation_entity_id?: string | null
          affiliation_label?: string | null
          affiliation_type?: string | null
          claim_text?: string | null
          confidence?: number | null
          content_hash?: string | null
          created_at?: string | null
          data_source?: string | null
          fetched_at?: string | null
          id?: string | null
          raw_data?: Json | null
          review_status?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          source_title?: string | null
          source_url?: string | null
          subject_actor_id?: string | null
          subject_politician_id?: string | null
          trust_level?: number | null
          updated_at?: string | null
          visible?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "public_affiliations_affiliation_actor_id_fkey"
            columns: ["affiliation_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_affiliation_entity_id_fkey"
            columns: ["affiliation_entity_id"]
            isOneToOne: false
            referencedRelation: "entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_actor_id_fkey"
            columns: ["subject_actor_id"]
            isOneToOne: false
            referencedRelation: "influence_actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_politician_id_fkey"
            columns: ["subject_politician_id"]
            isOneToOne: false
            referencedRelation: "politician_current_office_compensation"
            referencedColumns: ["politician_id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_politician_id_fkey"
            columns: ["subject_politician_id"]
            isOneToOne: false
            referencedRelation: "politician_data_observatory_overview"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_affiliations_subject_politician_id_fkey"
            columns: ["subject_politician_id"]
            isOneToOne: false
            referencedRelation: "politicians"
            referencedColumns: ["id"]
          },
        ]
      }
      public_current_office_compensation: {
        Row: {
          amount: number | null
          annual_amount: number | null
          annual_amount_eur: number | null
          chamber_id: string | null
          country_code: string | null
          country_name: string | null
          created_at: string | null
          currency: string | null
          date_to: string | null
          effective_date: string | null
          id: string | null
          jurisdiction: string | null
          notes: string | null
          office_title: string | null
          office_type: string | null
          period: string | null
          raw_data: Json | null
          role_patterns: string[] | null
          source_label: string | null
          source_type: string | null
          source_url: string | null
          trust_level: number | null
          updated_at: string | null
          year: number | null
        }
        Relationships: []
      }
    }
    Functions: {
      get_political_event_stats: { Args: never; Returns: Json }
      get_proposal_stats: { Args: never; Returns: Json }
      get_public_country_actor_samples: { Args: never; Returns: Json }
      get_public_country_stats: {
        Args: never
        Returns: {
          actor_count: number
          code: string
          continent: string
          global_party_count: number
          name: string
          parties: string[]
          parties_truncated: boolean
          party_count: number
        }[]
      }
      get_public_news_outlet_sync: { Args: never; Returns: Json }
      get_public_party_groups: { Args: never; Returns: Json }
      get_public_politician_directory: {
        Args: {
          p_country_code?: string
          p_limit?: number
          p_offset?: number
          p_query?: string
        }
        Returns: Json
      }
      get_public_position_groups: { Args: never; Returns: Json }
      increment_total_records: {
        Args: {
          p_delta: number
          p_source_type: Database["public"]["Enums"]["data_source_type"]
        }
        Returns: undefined
      }
      mcp_custom_access_token_hook: { Args: { event: Json }; Returns: Json }
      newsroom_analysis_job_create: {
        Args: {
          p_idempotency_key: string
          p_input: Json
          p_investigation_id: string
          p_job_type: string
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_append_audit: {
        Args: {
          p_editor_id: string
          p_event_type: string
          p_investigation_id: string
          p_oauth_client_id: string
          p_object_id: string
          p_object_type: string
          p_payload: Json
          p_request_id: string
        }
        Returns: string
      }
      newsroom_changeset_create: {
        Args: {
          p_idempotency_key: string
          p_investigation_id: string
          p_items: Json
          p_oauth_client_id: string
          p_rationale: string
          p_request_id?: string
          p_subject: string
          p_title: string
        }
        Returns: Json
      }
      newsroom_changeset_get: {
        Args: {
          p_changeset_id: string
          p_oauth_client_id: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_changeset_list: {
        Args: {
          p_investigation_id: string
          p_limit?: number
          p_oauth_client_id: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_changeset_preview: {
        Args: {
          p_changeset_id: string
          p_idempotency_key: string
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_changeset_publish: {
        Args: {
          p_changeset_id: string
          p_expected_canonical_version: number
          p_idempotency_key: string
          p_oauth_client_id: string
          p_preview_sha256: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_companion_apply_sync_result: {
        Args: {
          p_device_id: string
          p_job_id: string
          p_lease_token: string
          p_result: Json
        }
        Returns: Json
      }
      newsroom_companion_apply_zotero_pull_result: {
        Args: {
          p_device_id: string
          p_job_id: string
          p_lease_token: string
          p_result: Json
        }
        Returns: Json
      }
      newsroom_companion_apply_zotero_push_result: {
        Args: {
          p_device_id: string
          p_job_id: string
          p_lease_token: string
          p_result: Json
        }
        Returns: Json
      }
      newsroom_companion_assert_job: {
        Args: { p_device_id: string; p_job_id: string; p_lease_token: string }
        Returns: {
          attempts: number
          available_at: string
          cancel_requested_at: string | null
          created_at: string
          id: string
          idempotency_key: string
          input: Json
          investigation_id: string | null
          job_type: string
          last_error: Json | null
          lease_expires_at: string | null
          lease_owner: string | null
          lease_token_sha256: string | null
          max_attempts: number
          owner_editor_id: string
          progress: Json
          result: Json | null
          state: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "newsroom_jobs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      newsroom_companion_auth_material: {
        Args: { p_device_id: string }
        Returns: Json
      }
      newsroom_companion_complete: {
        Args: {
          p_device_id: string
          p_job_id: string
          p_lease_token: string
          p_result: Json
        }
        Returns: Json
      }
      newsroom_companion_fail: {
        Args: {
          p_device_id: string
          p_error: Json
          p_job_id: string
          p_lease_token: string
          p_retry_delay_seconds?: number
          p_retryable: boolean
        }
        Returns: Json
      }
      newsroom_companion_heartbeat: {
        Args: {
          p_device_id: string
          p_job_id: string
          p_lease_seconds?: number
          p_lease_token: string
          p_progress: Json
        }
        Returns: Json
      }
      newsroom_companion_job_context: {
        Args: { p_device_id: string; p_job_id: string; p_lease_token: string }
        Returns: Json
      }
      newsroom_companion_lease: {
        Args: {
          p_device_id: string
          p_job_types: string[]
          p_lease_seconds?: number
        }
        Returns: Json
      }
      newsroom_companion_mark_transition: {
        Args: { p_device_id: string }
        Returns: undefined
      }
      newsroom_companion_pairing_complete: {
        Args: {
          p_device_id: string
          p_fingerprint: string
          p_pairing_code_sha256: string
          p_request_id?: string
        }
        Returns: Json
      }
      newsroom_companion_pairing_material: {
        Args: { p_pairing_code_sha256: string }
        Returns: Json
      }
      newsroom_companion_request_accept: {
        Args: { p_device_id: string; p_nonce: string; p_signed_at: string }
        Returns: Json
      }
      newsroom_companion_start: {
        Args: {
          p_device_id: string
          p_job_id: string
          p_lease_seconds?: number
          p_lease_token: string
        }
        Returns: Json
      }
      newsroom_connector_authorize: {
        Args: {
          p_connector_type: string
          p_display_name: string
          p_execution_mode: string
          p_idempotency_key: string
          p_investigation_id: string
          p_local_root_id: string
          p_oauth_client_id: string
          p_pkce_code_challenge: string
          p_request_id?: string
          p_selected_remote_ids: string[]
          p_subject: string
        }
        Returns: Json
      }
      newsroom_connector_authorize_bound: {
        Args: {
          p_connector_type: string
          p_device_id: string
          p_display_name: string
          p_execution_mode: string
          p_idempotency_key: string
          p_investigation_id: string
          p_local_root_id: string
          p_oauth_client_id: string
          p_pkce_code_challenge: string
          p_request_id?: string
          p_selected_remote_ids: string[]
          p_subject: string
        }
        Returns: Json
      }
      newsroom_connector_disconnect: {
        Args: {
          p_connector_id: string
          p_idempotency_key: string
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_connector_job_create: {
        Args: {
          p_connector_id: string
          p_idempotency_key: string
          p_input: Json
          p_oauth_client_id: string
          p_operation: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_connector_list: {
        Args: {
          p_investigation_id: string
          p_oauth_client_id: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_create_investigation: {
        Args: {
          p_encryption_mode: string
          p_idempotency_key: string
          p_oauth_client_id: string
          p_request_id?: string
          p_slug: string
          p_subject: string
          p_summary: string
          p_title: string
        }
        Returns: Json
      }
      newsroom_device_list: {
        Args: { p_oauth_client_id: string; p_subject: string }
        Returns: Json
      }
      newsroom_device_pairing_begin: {
        Args: {
          p_age_recipient: string
          p_fingerprint: string
          p_idempotency_key: string
          p_key_id: string
          p_oauth_client_id: string
          p_request_id?: string
          p_request_public_key: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_device_revoke: {
        Args: {
          p_device_id: string
          p_idempotency_key: string
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_diagram_create: {
        Args: {
          p_idempotency_key: string
          p_investigation_id: string
          p_oauth_client_id: string
          p_request_id?: string
          p_scene_ciphertext: string
          p_scene_json: Json
          p_subject: string
          p_title: string
        }
        Returns: Json
      }
      newsroom_diagram_export:
        | {
            Args: {
              p_diagram_id: string
              p_expected_scene_sha256: string
              p_expected_version: number
              p_format: string
              p_idempotency_key: string
              p_oauth_client_id: string
              p_request_id?: string
              p_subject: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_diagram_id: string
              p_format: string
              p_idempotency_key: string
              p_oauth_client_id: string
              p_request_id?: string
              p_subject: string
            }
            Returns: Json
          }
      newsroom_diagram_export_complete: {
        Args: {
          p_export_sha256: string
          p_idempotency_key: string
          p_job_id: string
          p_oauth_client_id: string
          p_request_id?: string
          p_size_bytes: number
          p_subject: string
        }
        Returns: Json
      }
      newsroom_diagram_get: {
        Args: {
          p_diagram_id: string
          p_oauth_client_id: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_diagram_get_version: {
        Args: {
          p_diagram_id: string
          p_oauth_client_id: string
          p_subject: string
          p_version?: number
        }
        Returns: Json
      }
      newsroom_diagram_image_authorize: {
        Args: {
          p_evidence_version_id: string
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_diagram_image_candidates: {
        Args: {
          p_investigation_id: string
          p_limit?: number
          p_oauth_client_id: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_diagram_list: {
        Args: {
          p_investigation_id: string
          p_limit?: number
          p_oauth_client_id: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_diagram_reference_set: {
        Args: {
          p_diagram_version_id: string
          p_investigation_id: string
          p_references: Json
          p_scene_json: Json
        }
        Returns: undefined
      }
      newsroom_diagram_save:
        | {
            Args: {
              p_diagram_id: string
              p_expected_version: number
              p_idempotency_key: string
              p_oauth_client_id: string
              p_request_id?: string
              p_scene_ciphertext: string
              p_scene_json: Json
              p_subject: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_diagram_id: string
              p_expected_version: number
              p_idempotency_key: string
              p_oauth_client_id: string
              p_references: Json
              p_request_id?: string
              p_scene_ciphertext: string
              p_scene_json: Json
              p_subject: string
            }
            Returns: Json
          }
      newsroom_diagram_scene_image_bindings_valid: {
        Args: { p_scene: Json }
        Returns: boolean
      }
      newsroom_dispute_create: {
        Args: {
          p_assertion_id: string
          p_evidence_uri: string
          p_idempotency_key: string
          p_oauth_client_id: string
          p_reason: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_drive_managed_remote_id: {
        Args: { p_local_object_id: string }
        Returns: string
      }
      newsroom_drive_oauth_abort: {
        Args: { p_oauth_state: string; p_reason: string; p_request_id?: string }
        Returns: Json
      }
      newsroom_drive_oauth_code_complete: {
        Args: {
          p_connector_id: string
          p_material_reference: string
          p_oauth_state: string
          p_provider_subject: string
          p_request_id?: string
          p_secret_reference: string
        }
        Returns: Json
      }
      newsroom_drive_oauth_material_attach: {
        Args: {
          p_connector_id: string
          p_material_reference: string
          p_oauth_state: string
          p_request_id?: string
        }
        Returns: Json
      }
      newsroom_drive_oauth_pending: {
        Args: { p_oauth_state: string }
        Returns: Json
      }
      newsroom_drive_picker_context: {
        Args: {
          p_connector_id: string
          p_oauth_client_id: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_drive_secret_rotate: {
        Args: {
          p_actor?: string
          p_connector_id: string
          p_new_reference: string
          p_old_reference: string
        }
        Returns: Json
      }
      newsroom_drive_selection_complete: {
        Args: {
          p_connector_id: string
          p_oauth_client_id: string
          p_request_id?: string
          p_selected_files: Json
          p_subject: string
        }
        Returns: Json
      }
      newsroom_drive_watch_receive: {
        Args: {
          p_channel_id: string
          p_channel_token: string
          p_message_number: string
          p_resource_id: string
          p_resource_state: string
        }
        Returns: Json
      }
      newsroom_e2ee_envelope_add: {
        Args: {
          p_age_envelope: string
          p_device_id: string
          p_evidence_version_id: string
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_e2ee_member_activate: {
        Args: {
          p_device_id: string
          p_evidence_set_sha256: string
          p_investigation_id: string
          p_oauth_client_id: string
          p_request_id?: string
          p_signed_receipt: string
          p_subject: string
          p_target_editor_id: string
        }
        Returns: Json
      }
      newsroom_evidence_annotate: {
        Args: {
          p_body: string
          p_body_ciphertext: string
          p_evidence_version_id: string
          p_idempotency_key: string
          p_locator: Json
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
          p_supersedes_annotation_id: string
          p_tags: string[]
        }
        Returns: Json
      }
      newsroom_evidence_get: {
        Args: {
          p_evidence_id: string
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
          p_version?: number
        }
        Returns: Json
      }
      newsroom_evidence_key_prepare_begin: {
        Args: {
          p_idempotency_key: string
          p_investigation_id: string
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_evidence_key_prepare_complete: {
        Args: {
          p_allocation_id: string
          p_encryption_context: string
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
          p_wrapped_key_ref: string
        }
        Returns: Json
      }
      newsroom_evidence_search: {
        Args: {
          p_investigation_id: string
          p_limit?: number
          p_oauth_client_id: string
          p_query: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_evidence_upload_begin: {
        Args: {
          p_idempotency_key: string
          p_investigation_id: string
          p_metadata: Json
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_evidence_upload_commit: {
        Args: {
          p_idempotency_key: string
          p_metadata: Json
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
          p_upload_id: string
          p_upload_token: string
        }
        Returns: Json
      }
      newsroom_evidence_upload_inspection: {
        Args: { p_upload_id: string }
        Returns: Json
      }
      newsroom_get_investigation: {
        Args: {
          p_investigation_id: string
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_job_cancel: {
        Args: {
          p_idempotency_key: string
          p_job_id: string
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_job_get: {
        Args: { p_job_id: string; p_oauth_client_id: string; p_subject: string }
        Returns: Json
      }
      newsroom_list_investigations: {
        Args: {
          p_limit?: number
          p_oauth_client_id: string
          p_offset?: number
          p_subject: string
        }
        Returns: Json
      }
      newsroom_record_evidence_check: {
        Args: {
          p_actor_type: string
          p_check_type: string
          p_detail: Json
          p_device_id: string
          p_evidence_version_id: string
          p_input_sha256: string
          p_passed: boolean
          p_signed_result: string
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_require_editor: {
        Args: {
          p_oauth_client_id: string
          p_permission: string
          p_subject: string
        }
        Returns: string
      }
      newsroom_require_membership: {
        Args: {
          p_allowed_roles: string[]
          p_editor_id: string
          p_investigation_id: string
        }
        Returns: string
      }
      newsroom_review_queue_get: {
        Args: {
          p_investigation_id: string
          p_limit?: number
          p_oauth_client_id: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_review_record: {
        Args: {
          p_changeset_id: string
          p_decision: string
          p_idempotency_key: string
          p_notes: string
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_set_member: {
        Args: {
          p_access_state: string
          p_expires_at: string
          p_idempotency_key: string
          p_investigation_id: string
          p_oauth_client_id: string
          p_request_id?: string
          p_role: string
          p_subject: string
          p_target_editor_id: string
        }
        Returns: Json
      }
      newsroom_sync_plan_create: {
        Args: {
          p_connector_id: string
          p_direction: string
          p_idempotency_key: string
          p_items: Json
          p_oauth_client_id: string
          p_request_id?: string
          p_requested_permissions: string[]
          p_subject: string
        }
        Returns: Json
      }
      newsroom_sync_run: {
        Args: {
          p_confirmation: boolean
          p_idempotency_key: string
          p_oauth_client_id: string
          p_plan_hash: string
          p_plan_id: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_sync_watch_set: {
        Args: {
          p_connector_id: string
          p_enabled: boolean
          p_idempotency_key: string
          p_interval_seconds: number
          p_oauth_client_id: string
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
      newsroom_update_investigation: {
        Args: {
          p_expected_version: number
          p_idempotency_key: string
          p_investigation_id: string
          p_oauth_client_id: string
          p_request_id?: string
          p_status: string
          p_subject: string
          p_summary: string
          p_title: string
        }
        Returns: Json
      }
      newsroom_verify_audit_chain: {
        Args: { p_investigation_id: string }
        Returns: Json
      }
      newsroom_worker_analysis_result: {
        Args: {
          p_job_id: string
          p_lease_token: string
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_complete: {
        Args: {
          p_job_id: string
          p_lease_token: string
          p_result: Json
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_drive_apply_sync_result: {
        Args: {
          p_job_id: string
          p_lease_token: string
          p_result: Json
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_drive_complete: {
        Args: {
          p_job_id: string
          p_lease_token: string
          p_result: Json
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_drive_context: {
        Args: {
          p_job_id: string
          p_lease_token: string
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_drive_secret_rotate: {
        Args: {
          p_connector_id: string
          p_job_id: string
          p_lease_token: string
          p_new_reference: string
          p_old_reference: string
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_drive_watch_complete: {
        Args: {
          p_job_id: string
          p_lease_token: string
          p_result: Json
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_drive_watch_context: {
        Args: {
          p_job_id: string
          p_lease_token: string
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_evidence_context: {
        Args: {
          p_job_id: string
          p_lease_token: string
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_fail: {
        Args: {
          p_error: Json
          p_job_id: string
          p_lease_token: string
          p_retry_delay_seconds?: number
          p_retryable: boolean
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_heartbeat: {
        Args: {
          p_job_id: string
          p_lease_seconds?: number
          p_lease_token: string
          p_progress: Json
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_lease: {
        Args: {
          p_job_types: string[]
          p_lease_seconds?: number
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_record_evidence_check: {
        Args: {
          p_check_type: string
          p_detail: Json
          p_input_sha256: string
          p_job_id: string
          p_lease_token: string
          p_passed: boolean
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_start: {
        Args: {
          p_job_id: string
          p_lease_seconds?: number
          p_lease_token: string
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_store_text_chunks: {
        Args: {
          p_chunks: Json
          p_job_id: string
          p_lease_token: string
          p_parser_version: string
          p_worker_identity: string
        }
        Returns: Json
      }
      newsroom_worker_token_hash: { Args: { p_token: string }; Returns: string }
      newsroom_zotero_managed_remote_id: {
        Args: { p_local_object_id: string }
        Returns: string
      }
      submit_mcp_relationship_proposals: {
        Args: {
          p_evidence: Json
          p_idempotency_key: string
          p_oauth_client_id: string
          p_proposals: Json
          p_request_id?: string
          p_subject: string
        }
        Returns: Json
      }
    }
    Enums: {
      data_source_type:
        | "eu_parliament"
        | "un_digital_library"
        | "twitter"
        | "official_record"
        | "news"
        | "financial_filing"
        | "parliamentary_record"
        | "court_filing"
        | "lobby_register"
        | "wikipedia"
        | "parltrack"
        | "transparency_register"
        | "lobbyfacts"
        | "eurostat_cofog"
        | "eurostat_macro"
        | "integrity_watch"
        | "gdelt"
        | "archive_twitter"
        | "llm_extraction"
        | "opencorporates"
        | "transparency_international"
        | "parlamento_pt"
        | "congreso_es"
        | "oireachtas"
        | "sejm"
        | "riksdag"
        | "tweedekamer"
        | "assemblee_nationale"
        | "bundestag_dip"
        | "folketinget"
        | "riigikogu"
        | "parlament_at"
        | "eduskunta"
        | "dz_rs"
        | "parliament_bg"
        | "chd_lu"
        | "lachambre_be"
        | "psp_cz"
        | "senato_ddl"
        | "saeima_lv"
        | "senat_ro"
        | "sabor_hr"
        | "eseimas_lt"
        | "hellenic_parliament"
        | "nrsr_sk"
        | "camera_atti"
        | "cyprus_budget_archive"
        | "hungary_budget_archive"
        | "malta_budget_archive"
        | "us_lda"
        | "us_fara"
        | "eu_transparency_register"
        | "opensanctions"
        | "wikidata_affiliation"
        | "curated_influence_media"
        | "tier1_news"
        | "wikidata_roster"
      political_event_type:
        | "vote"
        | "speech"
        | "committee_join"
        | "committee_leave"
        | "election"
        | "appointment"
        | "resignation"
        | "scandal"
        | "policy_change"
        | "party_switch"
        | "legislation_sponsored"
        | "foreign_meeting"
        | "lobbying_meeting"
        | "corporate_event"
        | "financial_disclosure"
        | "social_media"
        | "travel"
        | "donation_received"
        | "public_statement"
        | "court_case"
        | "media_appearance"
      sentiment_type: "positive" | "negative" | "neutral"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      data_source_type: [
        "eu_parliament",
        "un_digital_library",
        "twitter",
        "official_record",
        "news",
        "financial_filing",
        "parliamentary_record",
        "court_filing",
        "lobby_register",
        "wikipedia",
        "parltrack",
        "transparency_register",
        "lobbyfacts",
        "eurostat_cofog",
        "eurostat_macro",
        "integrity_watch",
        "gdelt",
        "archive_twitter",
        "llm_extraction",
        "opencorporates",
        "transparency_international",
        "parlamento_pt",
        "congreso_es",
        "oireachtas",
        "sejm",
        "riksdag",
        "tweedekamer",
        "assemblee_nationale",
        "bundestag_dip",
        "folketinget",
        "riigikogu",
        "parlament_at",
        "eduskunta",
        "dz_rs",
        "parliament_bg",
        "chd_lu",
        "lachambre_be",
        "psp_cz",
        "senato_ddl",
        "saeima_lv",
        "senat_ro",
        "sabor_hr",
        "eseimas_lt",
        "hellenic_parliament",
        "nrsr_sk",
        "camera_atti",
        "cyprus_budget_archive",
        "hungary_budget_archive",
        "malta_budget_archive",
        "us_lda",
        "us_fara",
        "eu_transparency_register",
        "opensanctions",
        "wikidata_affiliation",
        "curated_influence_media",
        "tier1_news",
        "wikidata_roster",
      ],
      political_event_type: [
        "vote",
        "speech",
        "committee_join",
        "committee_leave",
        "election",
        "appointment",
        "resignation",
        "scandal",
        "policy_change",
        "party_switch",
        "legislation_sponsored",
        "foreign_meeting",
        "lobbying_meeting",
        "corporate_event",
        "financial_disclosure",
        "social_media",
        "travel",
        "donation_received",
        "public_statement",
        "court_case",
        "media_appearance",
      ],
      sentiment_type: ["positive", "negative", "neutral"],
    },
  },
} as const
