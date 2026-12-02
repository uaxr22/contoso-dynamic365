using System;
using System.ServiceModel;
using Microsoft.Xrm.Sdk;

namespace Contoso.L2R.Common
{
    /// <summary>Wraps the services a plug-in needs for one execution.</summary>
    public sealed class LocalPluginContext
    {
        public LocalPluginContext(IServiceProvider serviceProvider)
        {
            if (serviceProvider == null) throw new InvalidPluginExecutionException("serviceProvider is null.");

            ExecutionContext = (IPluginExecutionContext)serviceProvider.GetService(typeof(IPluginExecutionContext));
            TracingService = (ITracingService)serviceProvider.GetService(typeof(ITracingService));
            var factory = (IOrganizationServiceFactory)serviceProvider.GetService(typeof(IOrganizationServiceFactory));

            // Runs as the calling user: respects security for anything the user does directly.
            UserService = factory.CreateOrganizationService(ExecutionContext.UserId);
            // Runs as SYSTEM: for writes to protected fields (score, grade) that users cannot edit.
            SystemService = factory.CreateOrganizationService(null);
        }

        public IPluginExecutionContext ExecutionContext { get; private set; }
        public ITracingService TracingService { get; private set; }
        public IOrganizationService UserService { get; private set; }
        public IOrganizationService SystemService { get; private set; }

        public const int StagePreValidation = 10;
        public const int StagePreOperation = 20;
        public const int StagePostOperation = 40;

        public void Trace(string format, params object[] args)
        {
            if (TracingService == null) return;
            TracingService.Trace(args == null || args.Length == 0 ? format : string.Format(format, args));
        }

        public Entity GetTargetEntity()
        {
            object target;
            if (ExecutionContext.InputParameters.TryGetValue("Target", out target) && target is Entity)
                return (Entity)target;
            return null;
        }

        public Entity GetPreImage(string name = "PreImage")
        {
            Entity image;
            return ExecutionContext.PreEntityImages.TryGetValue(name, out image) ? image : null;
        }

        public Entity GetPostImage(string name = "PostImage")
        {
            Entity image;
            return ExecutionContext.PostEntityImages.TryGetValue(name, out image) ? image : null;
        }

        /// <summary>Reads an attribute from the target first, then falls back to an image.</summary>
        public T GetValue<T>(Entity target, Entity image, string attribute)
        {
            if (target != null && target.Contains(attribute)) return target.GetAttributeValue<T>(attribute);
            if (image != null && image.Contains(attribute)) return image.GetAttributeValue<T>(attribute);
            return default(T);
        }
    }

    /// <summary>
    /// Base class: consistent tracing, guard rails and error translation for every plug-in.
    /// Derived classes implement <see cref="ExecutePlugin"/> only.
    /// </summary>
    public abstract class PluginBase : IPlugin
    {
        protected PluginBase(string unsecureConfiguration, string secureConfiguration)
        {
            UnsecureConfiguration = unsecureConfiguration;
            SecureConfiguration = secureConfiguration;
        }

        protected string UnsecureConfiguration { get; private set; }
        protected string SecureConfiguration { get; private set; }

        /// <summary>Upper bound on pipeline depth; stops runaway recursion between plug-ins and flows.</summary>
        protected virtual int MaxDepth { get { return 4; } }

        public void Execute(IServiceProvider serviceProvider)
        {
            var local = new LocalPluginContext(serviceProvider);
            var name = GetType().Name;
            var ctx = local.ExecutionContext;

            local.Trace("{0}: {1} {2} stage {3} depth {4} corr {5}",
                name, ctx.MessageName, ctx.PrimaryEntityName, ctx.Stage, ctx.Depth, ctx.CorrelationId);

            if (ctx.Depth > MaxDepth)
            {
                local.Trace("{0}: depth {1} exceeds {2}; exiting.", name, ctx.Depth, MaxDepth);
                return;
            }

            try
            {
                ExecutePlugin(local);
            }
            catch (InvalidPluginExecutionException)
            {
                throw; // business-rule message meant for the user
            }
            catch (FaultException<OrganizationServiceFault> ex)
            {
                local.Trace("{0}: Dataverse fault {1}: {2}", name, ex.Detail != null ? ex.Detail.ErrorCode : 0, ex.Message);
                throw new InvalidPluginExecutionException(
                    string.Format("{0} could not complete: {1}", name, ex.Message), ex);
            }
            catch (Exception ex)
            {
                local.Trace("{0}: unexpected error {1}", name, ex);
                throw new InvalidPluginExecutionException(
                    string.Format("An unexpected error occurred in {0}. Correlation id: {1}", name, ctx.CorrelationId), ex);
            }
        }

        protected abstract void ExecutePlugin(LocalPluginContext context);
    }
}
