package com.mustrysolutions.powerchartultra.designer;

import com.inductiveautomation.ignition.common.licensing.LicenseState;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.designer.model.AbstractDesignerModuleHook;
import com.inductiveautomation.ignition.designer.model.DesignerContext;
import com.inductiveautomation.perspective.designer.DesignerComponentRegistry;
import com.inductiveautomation.perspective.designer.api.PerspectiveDesignerInterface;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/** Designer hook: puts PowerChart Ultra in the Perspective component palette. */
public class PowerChartUltraDesignerHook extends AbstractDesignerModuleHook {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Designer");

    private DesignerComponentRegistry registry;

    @Override
    public void startup(DesignerContext context, LicenseState activationState) throws Exception {
        PerspectiveDesignerInterface pdi = PerspectiveDesignerInterface.get(context);
        this.registry = pdi.getDesignerComponentRegistry();
        log.info("Registering PowerChart Ultra in the Designer.");
        PowerChartUltraModule.COMPONENTS.forEach(this.registry::registerComponent);
    }

    @Override
    public void shutdown() {
        if (this.registry != null) {
            PowerChartUltraModule.COMPONENTS.forEach(d -> this.registry.removeComponent(d.id()));
        }
    }
}
